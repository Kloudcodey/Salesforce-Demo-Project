
public with sharing class StudentCreationHandler {

    public class Request {
        @InvocableVariable(label='Lead Record ID' required=true)
        public Id leadId;
    }

    // Existing method for Salesforce Flow compatibility
    @InvocableMethod(
        label='Create Student from Converted Lead'
        description='Creates or updates a Student record using converted Lead information.'
    )
    public static void createStudent(List<Request> requests) {

        if (requests == null || requests.isEmpty()) {
            return;
        }

        Set<Id> leadIds = new Set<Id>();

        for (Request req : requests) {
            if (req != null && req.leadId != null) {
                leadIds.add(req.leadId);
            }
        }

        createStudentsForConvertedLeads(leadIds);
    }

    // New method called by LeadConversionHandler
    public static Map<Id, Id> createStudentsForConvertedLeads(
        Set<Id> leadIds
    ) {

        Map<Id, Id> studentByLeadId = new Map<Id, Id>();

        if (leadIds == null || leadIds.isEmpty()) {
            return studentByLeadId;
        }

        List<Lead> convertedLeads = [
            SELECT Id, FirstName, LastName, Company, Email,
                   Phone, MobilePhone, IsConverted,
                   ConvertedAccountId, ConvertedContactId
            FROM Lead
            WHERE Id IN :leadIds
        ];

        List<Student__c> students = new List<Student__c>();
        List<Id> studentLeadIds = new List<Id>();

        for (Lead ld : convertedLeads) {

            if (!ld.IsConverted) {
                continue;
            }

            if (
                ld.ConvertedAccountId == null ||
                ld.ConvertedContactId == null ||
                String.isBlank(ld.Email)
            ) {
                continue;
            }

            Student__c student = new Student__c();

            student.Account__c = ld.ConvertedAccountId;
            student.Contact__c = ld.ConvertedContactId;

            student.First_Name__c = ld.FirstName;
            student.Last_Name__c = ld.LastName;
            student.Email__c = ld.Email.trim().toLowerCase();

            student.Company__c = ld.Company;
            student.Phone__c = ld.Phone;
            student.Mobile__c = ld.MobilePhone;

            student.Registration_Date__c = Date.today();
            student.Status__c = 'Prospect';

            student.Student_Type__c = String.isBlank(ld.Company)
                ? 'Individual'
                : 'Corporate';

            students.add(student);
            studentLeadIds.add(ld.Id);
        }

        if (students.isEmpty()) {
            return studentByLeadId;
        }

        Database.UpsertResult[] results = Database.upsert(
            students,
            Student__c.Email__c,
            false
        );

        for (Integer i = 0; i < results.size(); i++) {

            if (results[i].isSuccess()) {

                studentByLeadId.put(
                    studentLeadIds[i],
                    results[i].getId()
                );

            } else {

                for (Database.Error err : results[i].getErrors()) {
                    System.debug(
                        LoggingLevel.ERROR,
                        'Student creation error for Lead ' +
                        studentLeadIds[i] + ': ' +
                        err.getMessage()
                    );
                }
            }
        }

        return studentByLeadId;
    }
}
