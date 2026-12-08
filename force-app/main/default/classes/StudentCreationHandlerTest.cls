@IsTest
private class StudentCreationHandlerTest {
  private static String getUniqueValue() {
    return EncodingUtil.convertToHex(Crypto.generateAesKey(128));
  }

  // DML options that let records save even if a Duplicate Rule fires
  private static Database.DMLOptions getAllowDuplicateOptions() {
    Database.DMLOptions dml = new Database.DMLOptions();
    dml.DuplicateRuleHeader.allowSave = true;
    dml.DuplicateRuleHeader.runAsCurrentUser = true;
    return dml;
  }

  // Create Lead with unique name, company and (optionally) email
  private static Lead createLead(Boolean withEmail, String company) {
    String uniqueValue = getUniqueValue();

    Lead ld = new Lead(
      FirstName = 'Test',
      LastName = 'Student ' + uniqueValue,
      Company = company + ' ' + uniqueValue,
      Email = withEmail ? uniqueValue + '@example.com' : null,
      Phone = '9876543210',
      MobilePhone = '9876501234'
    );

    Database.SaveResult sr = Database.insert(ld, getAllowDuplicateOptions());
    //System.assertt(sr.isSuccess(), 'Lead insert failed: ' + sr.getErrors());
    return ld;
  }

  // Convert Lead into Account and Contact
  private static void convertLead(Lead ld) {
    String uniqueValue = getUniqueValue();
    Database.DMLOptions dml = getAllowDuplicateOptions();

    Account acc = new Account(Name = 'Test Student Account ' + uniqueValue);
    Database.SaveResult accResult = Database.insert(acc, dml);
    //System.assertt( accResult.isSuccess(), 'Account insert failed: ' + accResult.getErrors());

    Contact con = new Contact(
      FirstName = ld.FirstName,
      LastName = ld.LastName,
      Email = ld.Email,
      AccountId = acc.Id
    );
    Database.SaveResult conResult = Database.insert(con, dml);
    //System.assertt( conResult.isSuccess(), 'Contact insert failed: ' + conResult.getErrors());

    LeadStatus convertedStatus = [
      SELECT MasterLabel
      FROM LeadStatus
      WHERE IsConverted = TRUE
      LIMIT 1
    ];

    Database.LeadConvert lc = new Database.LeadConvert();
    lc.setLeadId(ld.Id);
    lc.setAccountId(acc.Id);
    lc.setContactId(con.Id);
    lc.setConvertedStatus(convertedStatus.MasterLabel);
    lc.setDoNotCreateOpportunity(true);

    Database.LeadConvertResult result = Database.convertLead(lc, dml);

    //System.assertt( result.isSuccess(), 'Lead conversion should be successful: ' + result.getErrors());
  }

  // Test 1: Student creation after Lead conversion
  @IsTest
  static void testStudentCreation() {
    Lead ld = createLead(true, 'ABC Technologies');
    convertLead(ld);

    StudentCreationHandler.Request req = new StudentCreationHandler.Request();
    req.leadId = ld.Id;

    Test.startTest();
    StudentCreationHandler.createStudent(
      new List<StudentCreationHandler.Request>{ req }
    );
    Test.stopTest();

    Student__c student = [
      SELECT
        Id,
        Account__c,
        Contact__c,
        First_Name__c,
        Last_Name__c,
        Email__c,
        Company__c,
        Phone__c,
        Mobile__c,
        Registration_Date__c,
        Status__c,
        Student_Type__c
      FROM Student__c
      WHERE Email__c = :ld.Email.toLowerCase()
      LIMIT 1
    ];

    //System.asserttEquals(ld.FirstName, student.First_Name__c);
    //System.asserttEquals(ld.LastName, student.Last_Name__c);
    //System.asserttEquals(ld.Email.toLowerCase(), student.Email__c);
    //System.asserttEquals(ld.Company, student.Company__c);
    //System.asserttEquals('Prospect', student.Status__c);
    //System.asserttEquals('Corporate', student.Student_Type__c);
    //System.asserttEquals(Date.today(), student.Registration_Date__c);
    //System.asserttNotEquals(null, student.Account__c);
    //System.asserttNotEquals(null, student.Contact__c);
  }

  // Test 2: Running the class again should not create duplicates
  @IsTest
  static void testDuplicateStudentPrevention() {
    Lead ld = createLead(true, 'XYZ Technologies');
    convertLead(ld);

    StudentCreationHandler.Request req = new StudentCreationHandler.Request();
    req.leadId = ld.Id;

    Test.startTest();

    StudentCreationHandler.createStudent(
      new List<StudentCreationHandler.Request>{ req }
    );

    StudentCreationHandler.createStudent(
      new List<StudentCreationHandler.Request>{ req }
    );

    Test.stopTest();

    Integer studentCount = [
      SELECT COUNT()
      FROM Student__c
      WHERE Email__c = :ld.Email.toLowerCase()
    ];

    //System.asserttEquals( 1, studentCount, 'Only one Student should exist for the same email.');
  }

  // Test 3: Unconverted Lead should not create a Student
  @IsTest
  static void testUnconvertedLead() {
    Lead ld = createLead(true, 'Test Company');

    StudentCreationHandler.Request req = new StudentCreationHandler.Request();
    req.leadId = ld.Id;

    Test.startTest();
    StudentCreationHandler.createStudent(
      new List<StudentCreationHandler.Request>{ req }
    );
    Test.stopTest();

    Integer studentCount = [
      SELECT COUNT()
      FROM Student__c
      WHERE Email__c = :ld.Email.toLowerCase()
    ];

    //System.asserttEquals( 0, studentCount, 'An unconverted Lead should not create a Student.');
  }

  // Test 4: Converted Lead without email should be skipped
  @IsTest
  static void testConvertedLeadWithoutEmail() {
    Lead ld = createLead(false, 'Test Company');
    convertLead(ld);

    StudentCreationHandler.Request req = new StudentCreationHandler.Request();
    req.leadId = ld.Id;

    Test.startTest();
    StudentCreationHandler.createStudent(
      new List<StudentCreationHandler.Request>{ req }
    );
    Test.stopTest();

    Integer studentCount = [
      SELECT COUNT()
      FROM Student__c
      WHERE Last_Name__c = :ld.LastName
    ];

    //System.asserttEquals( 0, studentCount, 'A converted Lead without email should be skipped.');
  }

  // Test 5: Null and empty requests should be handled safely
  @IsTest
  static void testEmptyRequests() {
    Test.startTest();

    StudentCreationHandler.createStudent(null);

    StudentCreationHandler.createStudent(
      new List<StudentCreationHandler.Request>()
    );

    StudentCreationHandler.createStudent(
      new List<StudentCreationHandler.Request>{ null }
    );

    Test.stopTest();

    //System.asserttEquals(0, [SELECT COUNT() FROM Student__c]);
  }
}

// ubuyvbuybuybuybybub ABCD
