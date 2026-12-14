
public with sharing class OpportunityClosedWonHandler {

    public static void handleClosedWon(
        List<Opportunity> closedWonOpportunities
    ) {

        if (
            closedWonOpportunities == null ||
            closedWonOpportunities.isEmpty()
        ) {
            return;
        }

        Set<Id> opportunityIds = new Set<Id>();

        for (Opportunity opp : closedWonOpportunities) {
            opportunityIds.add(opp.Id);
        }

        // Step 1: Get Opportunity and related Course details
        Map<Id, Opportunity> opportunityMap =
            new Map<Id, Opportunity>([
                SELECT Id, Name, AccountId, Student__c,
                       Course__c, Amount,
                       Course__r.Delivery_Format__c,
                       Course__r.End_Date__c
                FROM Opportunity
                WHERE Id IN :opportunityIds
            ]);

        // Step 2: Find existing Enrollments
        Set<String> sourceOpportunityIds = new Set<String>();

        for (Id oppId : opportunityIds) {
            sourceOpportunityIds.add(String.valueOf(oppId));
        }

        Set<String> existingEnrollmentSources =
            new Set<String>();

        for (Enrollment__c enrollment : [
            SELECT Id, Source_Opportunity_ID__c
            FROM Enrollment__c
            WHERE Source_Opportunity_ID__c
                IN :sourceOpportunityIds
        ]) {
            existingEnrollmentSources.add(
                enrollment.Source_Opportunity_ID__c
            );
        }

        // Step 3: Prepare Enrollment and Student records
        List<Enrollment__c> enrollments =
            new List<Enrollment__c>();

        Map<Id, Student__c> studentsToUpdate =
            new Map<Id, Student__c>();

        for (Opportunity triggerOpp : closedWonOpportunities) {

            Opportunity opp = opportunityMap.get(triggerOpp.Id);

            if (opp == null) {
                triggerOpp.addError(
                    'Opportunity details could not be retrieved.'
                );
                continue;
            }

            // Validate Student
            if (opp.Student__c == null) {
                triggerOpp.addError(
                    'A Student must be linked before closing this Opportunity as Won.'
                );
                continue;
            }

            // Validate Course
            if (opp.Course__c == null) {
                triggerOpp.addError(
                    'A Course must be linked before closing this Opportunity as Won.'
                );
                continue;
            }

            // Prepare Student activation
            studentsToUpdate.put(
                opp.Student__c,
                new Student__c(
                    Id = opp.Student__c,
                    Status__c = 'Active'
                )
            );

            String sourceOpportunityId =
                String.valueOf(opp.Id);

            // Do not create duplicate Enrollment
            if (existingEnrollmentSources.contains(
                sourceOpportunityId
            )) {
                continue;
            }

            // Map Course Delivery Format to Enrollment Type
            String enrollmentType =
                getEnrollmentType(
                    opp.Course__r.Delivery_Format__c
                );

            if (enrollmentType == null) {
                triggerOpp.addError(
                    'The Course Delivery Format is missing or invalid.'
                );
                continue;
            }

            Enrollment__c enrollment = new Enrollment__c();

            enrollment.Opportunity__c = opp.Id;
            enrollment.Student__c = opp.Student__c;
            enrollment.Course__c = opp.Course__c;

            enrollment.Enrollment_Date__c = Date.today();
            enrollment.Enrollment_Fee__c =
                opp.Amount == null ? 0 : opp.Amount;

            enrollment.Enrollment_Type__c =
                enrollmentType;

            enrollment.Status__c = 'Not Started';
            enrollment.Payment_Status__c = 'Unpaid';

            enrollment.Expected_Completion_Date__c =
                opp.Course__r.End_Date__c;

            enrollment.Source_Opportunity_ID__c =
                sourceOpportunityId;

            enrollments.add(enrollment);
        }

        // Step 4: Create Enrollment records
        if (!enrollments.isEmpty()) {
            insert enrollments;
        }

        // Step 5: Update Student Status
        if (!studentsToUpdate.isEmpty()) {
            update studentsToUpdate.values();
        }
    }

    // Convert Course Delivery Format to Enrollment Type
    private static String getEnrollmentType(
        String deliveryFormat
    ) {

        if (
            deliveryFormat == 'Virtual Live' ||
            deliveryFormat == 'On Demand'
        ) {
            return 'Online';
        }

        if (deliveryFormat == 'In Person') {
            return 'Offline';
        }

        if (deliveryFormat == 'Hybrid') {
            return 'Hybrid';
        }

        return null;
    }
}
