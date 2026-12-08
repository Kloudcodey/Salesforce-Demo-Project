public with sharing class StudentCreationHandler {
  public class Request {
    @InvocableVariable(label='Lead Record ID' required=true)
    public Id leadId;
  }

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

    if (leadIds.isEmpty()) {
      return;
    }

    List<Lead> convertedLeads = [
      SELECT
        Id,
        FirstName,
        LastName,
        Company,
        Email,
        Phone,
        MobilePhone,
        IsConverted,
        ConvertedAccountId,
        ConvertedContactId
      FROM Lead
      WHERE Id IN :leadIds
    ];

    List<Student__c> students = new List<Student__c>();

    for (Lead ld : convertedLeads) {
      // Process only successfully converted Leads.
      if (!ld.IsConverted) {
        continue;
      }

      // Account and Contact are required Student relationships.
      if (
        ld.ConvertedAccountId == null ||
        ld.ConvertedContactId == null ||
        String.isBlank(ld.Email)
      ) {
        continue;
      }

      Student__c student = new Student__c();

      // Related records
      student.Account__c = ld.ConvertedAccountId;
      student.Contact__c = ld.ConvertedContactId;

      // Personal information
      student.First_Name__c = ld.FirstName;
      student.Last_Name__c = ld.LastName;
      student.Email__c = ld.Email.trim().toLowerCase();

      // Company information
      student.Company__c = ld.Company;

      // Contact information
      student.Phone__c = ld.Phone;
      student.Mobile__c = ld.MobilePhone;

      // Registration details
      student.Registration_Date__c = Date.today();

      // Default values
      student.Status__c = 'Prospect';

      student.Student_Type__c = String.isBlank(ld.Company)
        ? 'Individual'
        : 'Corporate';

      students.add(student);
    }

    if (!students.isEmpty()) {
      // Email__c is configured as an External ID.
      // Existing Student records with matching email are updated.
      Database.UpsertResult[] results = Database.upsert(
        students,
        Student__c.Email__c,
        false
      );

      for (Integer i = 0; i < results.size(); i++) {
        if (!results[i].isSuccess()) {
          for (Database.Error err : results[i].getErrors()) {
            System.debug(
              LoggingLevel.ERROR,
              'Student creation error: ' + err.getMessage()
            );
          }
        }
      }
    }
  }
}
// ubuyvbuybuybuybybub ABCD
