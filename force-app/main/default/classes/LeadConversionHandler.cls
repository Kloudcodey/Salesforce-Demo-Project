
public with sharing class LeadConversionHandler {

    public static void handleConvertedLeads(List<Lead> convertedLeads) {

        if (convertedLeads == null || convertedLeads.isEmpty()) {
            return;
        }

        Set<Id> leadIds = new Set<Id>();

        for (Lead ld : convertedLeads) {
            if (ld.Id != null && ld.IsConverted) {
                leadIds.add(ld.Id);
            }
        }

        if (leadIds.isEmpty()) {
            return;
        }

        // Step 1: Retrieve converted Lead details
        List<Lead> leads = [
            SELECT Id, FirstName, LastName, OwnerId, LeadSource,
                   IsConverted, ConvertedAccountId,
                   Interested_Course__c
            FROM Lead
            WHERE Id IN :leadIds
        ];

        // Step 2: Create or update Student records
        Map<Id, Id> studentByLeadId =
            StudentCreationHandler.createStudentsForConvertedLeads(leadIds);

        // Step 3: Collect Course IDs
        Set<Id> courseIds = new Set<Id>();

        for (Lead ld : leads) {
            if (ld.Interested_Course__c != null) {
                courseIds.add(ld.Interested_Course__c);
            }
        }

        Map<Id, Course__c> coursesById = new Map<Id, Course__c>();

        if (!courseIds.isEmpty()) {
            coursesById = new Map<Id, Course__c>([
                SELECT Id, Name, Title__c, Course_Fee__c,
                       Course_Status__c
                FROM Course__c
                WHERE Id IN :courseIds
            ]);
        }

        // Step 4: Find existing Opportunities
        Map<String, Opportunity> existingOpps =
            new Map<String, Opportunity>();

        for (Opportunity opp : [
            SELECT Id, Source_Lead_ID__c
            FROM Opportunity
            WHERE Source_Lead_ID__c IN :leadIds
        ]) {
            existingOpps.put(opp.Source_Lead_ID__c, opp);
        }

        // Step 5: Prepare Opportunities
        List<Opportunity> opportunities = new List<Opportunity>();

        for (Lead ld : leads) {

            // Student must exist before Opportunity creation
            Id studentId = studentByLeadId.get(ld.Id);

            if (studentId == null) {
                ld.addError(
                    'Student creation failed. Opportunity cannot be created.'
                );
                continue;
            }

            // Course selection is mandatory
            if (ld.Interested_Course__c == null) {
                ld.addError(
                    'Please select an Interested Course before converting this Lead.'
                );
                continue;
            }

            Course__c course = coursesById.get(ld.Interested_Course__c);

            if (course == null || course.Course_Status__c != 'Active') {
                ld.addError(
                    'The selected Course is not available or is inactive.'
                );
                continue;
            }

            String sourceLeadId = String.valueOf(ld.Id);

            // Avoid duplicate Opportunity creation
            if (existingOpps.containsKey(sourceLeadId)) {
                continue;
            }

            String courseTitle = String.isBlank(course.Title__c)
                ? course.Name
                : course.Title__c;

            String opportunityName =
                ld.LastName + ' - ' + courseTitle;

            if (opportunityName.length() > 120) {
                opportunityName = opportunityName.substring(0, 120);
            }

            Opportunity opp = new Opportunity();

            opp.Name = opportunityName;
            opp.AccountId = ld.ConvertedAccountId;
            opp.Student__c = studentId;
            opp.Course__c = course.Id;

            opp.OwnerId = ld.OwnerId;
            opp.LeadSource = ld.LeadSource;

            opp.StageName = 'Qualification';
            opp.CloseDate = Date.today().addDays(30);

            opp.Amount = course.Course_Fee__c;

            opp.Source_Lead_ID__c = sourceLeadId;

            opportunities.add(opp);
        }

        // Step 6: Insert Opportunities
        if (!opportunities.isEmpty()) {

            Database.SaveResult[] results =
                Database.insert(opportunities, false);

            for (Integer i = 0; i < results.size(); i++) {

                if (!results[i].isSuccess()) {

                    for (Database.Error err : results[i].getErrors()) {
                        System.debug(
                            LoggingLevel.ERROR,
                            'Opportunity creation failed: ' +
                            err.getMessage()
                        );
                    }
                }
            }
        }
    }
}
