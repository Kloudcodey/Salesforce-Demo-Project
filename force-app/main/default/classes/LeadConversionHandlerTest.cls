@isTest
private class LeadConversionHandlerTest {

    // ---------- Helpers ----------

    private static Course__c makeCourse(String title, String status, Decimal fee) {
        Course__c c = new Course__c(
            Title__c = title,
            Course_Fee__c = fee,
            Course_Status__c = status
        );
        insert c;
        // re-query so the auto-number Name is populated
        return [SELECT Id, Name, Title__c FROM Course__c WHERE Id = :c.Id];
    }

    private static Lead makeLead(String lastName, Id courseId) {
        Lead ld = new Lead(
            FirstName = 'Test',
            LastName = lastName,
            Company = 'Test Co',
            Email = 'test.' + lastName.left(10).deleteWhitespace() + '@example.com',
            LeadSource = 'Web',
            Interested_Course__c = courseId
        );
        insert ld;
        return ld;
    }

    private static void convert(List<Lead> leads) {
        LeadStatus cs = [SELECT MasterLabel FROM LeadStatus WHERE IsConverted = true LIMIT 1];
        List<Database.LeadConvert> lcs = new List<Database.LeadConvert>();
        for (Lead l : leads) {
            Database.LeadConvert lc = new Database.LeadConvert();
            lc.setLeadId(l.Id);
            lc.setConvertedStatus(cs.MasterLabel);
            lc.setDoNotCreateOpportunity(true); // handler creates the Opportunity
            lcs.add(lc);
        }
        Test.startTest();
        List<Database.LeadConvertResult> res = Database.convertLead(lcs);
        Test.stopTest();
        for (Database.LeadConvertResult r : res) {
            System.assert(r.isSuccess(), 'Lead conversion failed: ' + r.getErrors());
        }
    }

    private static List<Opportunity> oppsFor(Set<Id> leadIds) {
        Set<String> ids = new Set<String>();
        for (Id i : leadIds) {
            ids.add(String.valueOf(i));
        }
        return [
            SELECT Id, Name, AccountId, Student__c, Course__c, OwnerId,
                   LeadSource, StageName, CloseDate, Amount, Source_Lead_ID__c
            FROM Opportunity
            WHERE Source_Lead_ID__c IN :ids
        ];
    }

    // ---------- Trigger + Handler: happy path ----------

    @isTest
    static void convertLead_activeCourse_createsOpportunity() {
        Course__c course = makeCourse('Apex Mastery', 'Active', 1500);
        Lead ld = makeLead('Sharma', course.Id);

        convert(new List<Lead>{ ld });

        List<Opportunity> opps = oppsFor(new Set<Id>{ ld.Id });
        System.assertEquals(1, opps.size(), 'One Opportunity expected');

        Opportunity o = opps[0];
        Lead conv = [SELECT ConvertedAccountId, OwnerId FROM Lead WHERE Id = :ld.Id];

        System.assertEquals('Sharma - Apex Mastery', o.Name);
        System.assertEquals(conv.ConvertedAccountId, o.AccountId);
        System.assertEquals(course.Id, o.Course__c);
        System.assertNotEquals(null, o.Student__c, 'Student must be linked');
        System.assertEquals(conv.OwnerId, o.OwnerId);
        System.assertEquals('Web', o.LeadSource);
        System.assertEquals('Qualification', o.StageName);
        System.assertEquals(Date.today().addDays(30), o.CloseDate);
        System.assertEquals(1500, o.Amount);
    }

    @isTest
    static void convertLead_blankTitle_usesCourseName() {
        Course__c course = makeCourse(null, 'Active', 900);
        Lead ld = makeLead('Verma', course.Id);

        convert(new List<Lead>{ ld });

        List<Opportunity> opps = oppsFor(new Set<Id>{ ld.Id });
        System.assertEquals(1, opps.size());
        System.assertEquals('Verma - ' + course.Name, opps[0].Name);
    }

    @isTest
    static void convertLead_longName_truncatedTo120() {
        Course__c course = makeCourse('T'.repeat(50), 'Active', 500);
        Lead ld = makeLead('L'.repeat(80), course.Id); // 80 + 3 + 50 = 133 > 120

        convert(new List<Lead>{ ld });

        List<Opportunity> opps = oppsFor(new Set<Id>{ ld.Id });
        System.assertEquals(1, opps.size());
        System.assertEquals(120, opps[0].Name.length());
    }

    // ---------- Validation branches ----------

    @isTest
    static void convertLead_inactiveCourse_noOpportunity() {
        Course__c course = makeCourse('Old Title', 'Inactive', 700);
        Lead ld = makeLead('Gupta', course.Id);

        convert(new List<Lead>{ ld });

        System.assertEquals(0, oppsFor(new Set<Id>{ ld.Id }).size());
    }

    @isTest
    static void convertLead_noCourse_noOpportunity() {
        Lead ld = makeLead('Singh', null);

        convert(new List<Lead>{ ld });

        System.assertEquals(0, oppsFor(new Set<Id>{ ld.Id }).size());
    }

    // ---------- Trigger behaviour ----------

    @isTest
    static void updateWithoutConversion_noOpportunity() {
        Course__c course = makeCourse('Admin Basics', 'Active', 400);
        Lead ld = makeLead('Khan', course.Id);

        Test.startTest();
        ld.Company = 'Changed Co';
        update ld;
        Test.stopTest();

        System.assertEquals(0, oppsFor(new Set<Id>{ ld.Id }).size());
    }

    @isTest
    static void bulkConvert_createsOneOpportunityPerLead() {
        Course__c course = makeCourse('Bulk Course', 'Active', 1000);
        List<Lead> leads = new List<Lead>();
        for (Integer i = 0; i < 50; i++) {
            leads.add(new Lead(
                FirstName = 'Bulk',
                LastName = 'Lead' + i,
                Company = 'Bulk Co',
                Email = 'bulk' + i + '@example.com',
                LeadSource = 'Web',
                Interested_Course__c = course.Id
            ));
        }
        insert leads;

        convert(leads);

        Set<Id> ids = new Map<Id, Lead>(leads).keySet();
        System.assertEquals(50, oppsFor(ids).size());
    }

    // ---------- Handler called directly ----------

    @isTest
    static void handler_nullAndEmpty_noError() {
        LeadConversionHandler.handleConvertedLeads(null);
        LeadConversionHandler.handleConvertedLeads(new List<Lead>());
        System.assertEquals(0, [SELECT COUNT() FROM Opportunity]);
    }

    @isTest
    static void handler_unconvertedLead_ignored() {
        Course__c course = makeCourse('Ignored', 'Active', 300);
        Lead ld = makeLead('Rao', course.Id);

        LeadConversionHandler.handleConvertedLeads(new List<Lead>{ ld });

        System.assertEquals(0, oppsFor(new Set<Id>{ ld.Id }).size());
    }

    @isTest
    static void handler_calledTwice_noDuplicateOpportunity() {
        Course__c course = makeCourse('Dup Check', 'Active', 600);
        Lead ld = makeLead('Mehta', course.Id);
        convert(new List<Lead>{ ld });
        System.assertEquals(1, oppsFor(new Set<Id>{ ld.Id }).size());

        Lead converted = [SELECT Id, IsConverted FROM Lead WHERE Id = :ld.Id];
        LeadConversionHandler.handleConvertedLeads(new List<Lead>{ converted });

        System.assertEquals(1, oppsFor(new Set<Id>{ ld.Id }).size(), 'No duplicate expected');
    }
}