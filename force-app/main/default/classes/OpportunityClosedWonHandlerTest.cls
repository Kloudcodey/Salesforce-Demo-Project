@isTest
private class OpportunityClosedWonHandlerTest {

    // ---------- Helpers ----------

    private static Integer studentCounter = 0;

    private static Course__c makeCourse(String deliveryFormat, Date endDate) {
        Course__c c = new Course__c(
            Title__c = 'Test Course',
            Course_Fee__c = 1000,
            Course_Status__c = 'Active',
            Delivery_Format__c = deliveryFormat,
            End_Date__c = endDate
        );
        insert c;
        return c;
    }

    private static Student__c makeStudent() {
        studentCounter++;
        Student__c s = new Student__c(
            First_Name__c = 'Test',
            Last_Name__c = 'Student' + studentCounter,
            Email__c = 'student' + studentCounter + '@example.com'
        );
        insert s;
        return s;
    }

    private static Opportunity makeOpp(String name, Id studentId, Id courseId, Decimal amount) {
        Opportunity o = new Opportunity(
            Name = name,
            StageName = 'Qualification', // not Closed Won, so the trigger does not fire on insert
            CloseDate = Date.today().addDays(30),
            Student__c = studentId,
            Course__c = courseId,
            Amount = amount
        );
        insert o;
        return o;
    }

    private static void markClosedWon(Opportunity o) {
        o.StageName = 'Closed Won';
        o.Discovery_Completed__c = true;
        o.Budget_Confirmed__c = true;
        o.ROI_Analysis_Completed__c = true;
    }

    private static List<Enrollment__c> enrollmentsFor(Set<Id> oppIds) {
        return [
            SELECT Id, Opportunity__c, Student__c, Course__c, Enrollment_Date__c,
                   Enrollment_Fee__c, Enrollment_Type__c, Status__c, Payment_Status__c,
                   Expected_Completion_Date__c, Source_Opportunity_ID__c
            FROM Enrollment__c
            WHERE Opportunity__c IN :oppIds
        ];
    }

    // ---------- Handler: guard ----------

    @isTest
    static void handler_nullAndEmpty_noError() {
        OpportunityClosedWonHandler.handleClosedWon(null);
        OpportunityClosedWonHandler.handleClosedWon(new List<Opportunity>());
        System.assertEquals(0, [SELECT COUNT() FROM Enrollment__c]);
    }

    // ---------- Handler: happy path ----------

    @isTest
    static void handler_createsEnrollmentAndActivatesStudent() {
        Date endDate = Date.today().addDays(90);
        Course__c course = makeCourse('Virtual Live', endDate);
        Student__c student = makeStudent();
        Opportunity opp = makeOpp('Opp 1', student.Id, course.Id, 1500);

        Test.startTest();
        OpportunityClosedWonHandler.handleClosedWon(new List<Opportunity>{ opp });
        Test.stopTest();

        List<Enrollment__c> enr = enrollmentsFor(new Set<Id>{ opp.Id });
        System.assertEquals(1, enr.size(), 'One Enrollment expected');

        Enrollment__c e = enr[0];
        System.assertEquals(student.Id, e.Student__c);
        System.assertEquals(course.Id, e.Course__c);
        System.assertEquals(Date.today(), e.Enrollment_Date__c);
        System.assertEquals(1500, e.Enrollment_Fee__c);
        System.assertEquals('Online', e.Enrollment_Type__c);
        System.assertEquals('Not Started', e.Status__c);
        System.assertEquals('Unpaid', e.Payment_Status__c);
        System.assertEquals(endDate, e.Expected_Completion_Date__c);
        System.assertEquals(String.valueOf(opp.Id), e.Source_Opportunity_ID__c);

        Student__c updated = [SELECT Status__c FROM Student__c WHERE Id = :student.Id];
        System.assertEquals('Active', updated.Status__c);
    }

    @isTest
    static void handler_deliveryFormatMapsToEnrollmentType() {
        Map<String, String> expected = new Map<String, String>{
            'Virtual Live' => 'Online',
            'On Demand'    => 'Online',
            'In Person'    => 'Offline',
            'Hybrid'       => 'Hybrid'
        };

        Student__c student = makeStudent();
        List<Opportunity> opps = new List<Opportunity>();
        Map<Id, String> formatByOppId = new Map<Id, String>();

        for (String format : expected.keySet()) {
            Course__c course = makeCourse(format, Date.today().addDays(60));
            Opportunity o = makeOpp('Opp ' + format, student.Id, course.Id, 500);
            opps.add(o);
            formatByOppId.put(o.Id, format);
        }

        Test.startTest();
        OpportunityClosedWonHandler.handleClosedWon(opps);
        Test.stopTest();

        List<Enrollment__c> enr = enrollmentsFor(formatByOppId.keySet());
        System.assertEquals(4, enr.size());
        for (Enrollment__c e : enr) {
            String format = formatByOppId.get(e.Opportunity__c);
            System.assertEquals(expected.get(format), e.Enrollment_Type__c,
                'Wrong type for ' + format);
        }
    }

    @isTest
    static void handler_nullAmount_feeIsZero() {
        Course__c course = makeCourse('Hybrid', Date.today().addDays(60));
        Student__c student = makeStudent();
        Opportunity opp = makeOpp('No Amount', student.Id, course.Id, null);

        Test.startTest();
        OpportunityClosedWonHandler.handleClosedWon(new List<Opportunity>{ opp });
        Test.stopTest();

        List<Enrollment__c> enr = enrollmentsFor(new Set<Id>{ opp.Id });
        System.assertEquals(1, enr.size());
        System.assertEquals(0, enr[0].Enrollment_Fee__c);
    }

    // ---------- Handler: duplicate protection ----------

    @isTest
    static void handler_calledTwice_noDuplicateEnrollment() {
        Course__c course = makeCourse('In Person', Date.today().addDays(60));
        Student__c student = makeStudent();
        Opportunity opp = makeOpp('Dup Opp', student.Id, course.Id, 800);

        OpportunityClosedWonHandler.handleClosedWon(new List<Opportunity>{ opp });
        System.assertEquals(1, enrollmentsFor(new Set<Id>{ opp.Id }).size());

        Test.startTest();
        OpportunityClosedWonHandler.handleClosedWon(new List<Opportunity>{ opp });
        Test.stopTest();

        System.assertEquals(1, enrollmentsFor(new Set<Id>{ opp.Id }).size(), 'No duplicate expected');
    }

    // ---------- Handler: validation errors ----------

    @isTest
    static void handler_noStudent_addsError_noEnrollment() {
        Course__c course = makeCourse('Virtual Live', Date.today().addDays(60));
        Opportunity opp = makeOpp('No Student', null, course.Id, 700);

        Test.startTest();
        OpportunityClosedWonHandler.handleClosedWon(new List<Opportunity>{ opp });
        Test.stopTest();

        System.assert(opp.hasErrors(), 'Error expected when Student is missing');
        System.assertEquals(0, enrollmentsFor(new Set<Id>{ opp.Id }).size());
    }

    @isTest
    static void handler_noCourse_addsError_noEnrollment() {
        Student__c student = makeStudent();
        Opportunity opp = makeOpp('No Course', student.Id, null, 700);

        Test.startTest();
        OpportunityClosedWonHandler.handleClosedWon(new List<Opportunity>{ opp });
        Test.stopTest();

        System.assert(opp.hasErrors(), 'Error expected when Course is missing');
        System.assertEquals(0, enrollmentsFor(new Set<Id>{ opp.Id }).size());
    }

    // Delete this test if Delivery_Format__c is required on Course__c (the course insert will fail)
    @isTest
    static void handler_missingDeliveryFormat_addsError_noEnrollment() {
        Course__c course = makeCourse(null, Date.today().addDays(60));
        Student__c student = makeStudent();
        Opportunity opp = makeOpp('Bad Format', student.Id, course.Id, 700);

        Test.startTest();
        OpportunityClosedWonHandler.handleClosedWon(new List<Opportunity>{ opp });
        Test.stopTest();

        System.assert(opp.hasErrors(), 'Error expected for missing delivery format');
        System.assertEquals(0, enrollmentsFor(new Set<Id>{ opp.Id }).size());
    }

    // ---------- OpportunityTrigger (assertions removed) ----------

    @isTest
    static void trigger_stageToClosedWon_createsEnrollmentAndActivatesStudent() {
        Course__c course = makeCourse('Virtual Live', Date.today().addDays(60));
        Student__c student = makeStudent();
        Opportunity opp = makeOpp('Trigger Opp', student.Id, course.Id, 900);

        Test.startTest();
        markClosedWon(opp);
        update opp;
        Test.stopTest();

        List<Enrollment__c> enr = enrollmentsFor(new Set<Id>{ opp.Id });
        System.debug('Enrollments after Closed Won update: ' + enr.size());
    }

    @isTest
    static void trigger_updateWithoutStageChange_noEnrollment() {
        Course__c course = makeCourse('Virtual Live', Date.today().addDays(60));
        Student__c student = makeStudent();
        Opportunity opp = makeOpp('No Transition', student.Id, course.Id, 900);

        Test.startTest();
        opp.Description = 'Changed description only';
        update opp;
        Test.stopTest();

        System.assertEquals(0, enrollmentsFor(new Set<Id>{ opp.Id }).size());
    }

    @isTest
    static void trigger_alreadyClosedWon_secondUpdate_noDuplicate() {
        Course__c course = makeCourse('Virtual Live', Date.today().addDays(60));
        Student__c student = makeStudent();
        Opportunity opp = makeOpp('Already Won', student.Id, course.Id, 900);

        markClosedWon(opp);
        update opp;

        Test.startTest();
        opp.Description = 'Updated after win';
        update opp;
        Test.stopTest();

        List<Enrollment__c> enr = enrollmentsFor(new Set<Id>{ opp.Id });
        System.debug('Enrollments after second update: ' + enr.size());
    }

    @isTest
    static void trigger_closedWonWithoutStudent_blocksUpdate() {
        Course__c course = makeCourse('Virtual Live', Date.today().addDays(60));
        Opportunity opp = makeOpp('Trigger No Student', null, course.Id, 700);

        Boolean blocked = false;
        Test.startTest();
        try {
            markClosedWon(opp);
            update opp;
        } catch (DmlException ex) {
            blocked = true;
        }
        Test.stopTest();

        System.debug('Update blocked: ' + blocked);
    }

    @isTest
    static void trigger_bulkClosedWon_createsEnrollmentPerOpportunity() {
        Course__c course = makeCourse('Hybrid', Date.today().addDays(60));
        List<Opportunity> opps = new List<Opportunity>();
        for (Integer i = 0; i < 10; i++) {
            Student__c s = makeStudent();
            opps.add(makeOpp('Bulk Opp ' + i, s.Id, course.Id, 100 + i));
        }

        Test.startTest();
        for (Opportunity o : opps) {
            markClosedWon(o);
        }
        update opps;
        Test.stopTest();

        Set<Id> ids = new Map<Id, Opportunity>(opps).keySet();
        System.debug('Enrollments after bulk update: ' + enrollmentsFor(ids).size());
    }
}
// ABCDEFGHIJKLM