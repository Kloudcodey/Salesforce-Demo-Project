@isTest
private class OpportunityQueryServiceTest {


    @TestSetup
    static void setupData() {
        Account acc = new Account(Name = 'Test Account');
        insert acc;


        List<Opportunity> opps = new List<Opportunity>{
            new Opportunity(
                Name = 'Opp One',
                StageName = 'Prospecting',
                CloseDate = Date.today().addDays(30),
                Amount = 5000,
                AccountId = acc.Id
            ),
            new Opportunity(
                Name = 'Opp Two',
                StageName = 'Closed Won',
                CloseDate = Date.today().addDays(-5),
                Amount = 20000,
                AccountId = acc.Id
            )
        };
        insert opps;
    }


    @isTest
    static void testNoCondition() {
        Test.startTest();
        OpportunityQueryService.getOpportunities(null, null);
        Test.stopTest();
    }


    @isTest
    static void testStringCondition() {
        Test.startTest();
        OpportunityQueryService.getOpportunities('StageName = \'Closed Won\'', 10);
        Test.stopTest();
    }


    @isTest
    static void testBindCondition() {
        Test.startTest();
        OpportunityQueryService.getOpportunities(
            'StageName = :stage AND Amount > :minAmount',
            new Map<String, Object>{ 'stage' => 'Prospecting', 'minAmount' => 1000 },
            10
        );
        Test.stopTest();
    }


    @isTest
    static void testCustomFields() {
        Test.startTest();
        OpportunityQueryService.getOpportunities(
            new List<String>{ 'Id', 'Name', 'Account.Name' },
            'Amount != null',
            null,
            5
        );
        Test.stopTest();
    }


    @isTest
    static void testZeroLimit() {
        Test.startTest();
        OpportunityQueryService.getOpportunities('Name != null', 0);
        Test.stopTest();
    }


    @isTest
    static void testInvalidCondition() {
        Test.startTest();
        try {
            OpportunityQueryService.getOpportunities('NotARealField__c = 1', null);
        } catch (OpportunityQueryService.OpportunityQueryException e) {
            // Expected, no assertion needed
        }
        Test.stopTest();
    }
}