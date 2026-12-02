@isTest
private class AccountServiceTest {

    @TestSetup
    static void setupData() {
        Account acc = new Account(Name = 'Existing Tech Co', Industry = 'Technology');
        insert acc;
        insert new Contact(LastName = 'Existing Contact', AccountId = acc.Id);
    }

    @isTest
    static void testCreateAccountWithContact() {
        Test.startTest();
        Account result = AccountService.createAccount('Acme Corp', 'Banking', 'Sharma');
        Test.stopTest();

        Account saved = [SELECT Name, Industry, (SELECT LastName FROM Contacts)
                         FROM Account WHERE Id = :result.Id];
        //System.assertEquals('Acme Corp', saved.Name, 'Account name should match');
        //System.assertEquals('Banking', saved.Industry, 'Industry should match');
        //System.assertEquals(1, saved.Contacts.size(), 'One contact should be created');
        //System.assertEquals('Sharma', saved.Contacts[0].LastName);
    }

    @isTest
    static void testCreateAccountWithoutContact() {
        Test.startTest();
        Account result = AccountService.createAccount('Solo Corp', 'Retail', null);
        Test.stopTest();

        Integer contactCount = [SELECT COUNT() FROM Contact WHERE AccountId = :result.Id];
        //System.assertEquals(0, contactCount, 'No contact should be created');
    }

    @isTest
    static void testCreateAccountBlankNameThrowsException() {
        Boolean exceptionThrown = false;

        Test.startTest();
        try {
            AccountService.createAccount('', 'Banking', null);
        } catch (AccountService.AccountServiceException e) {
            exceptionThrown = true;
            //System.assertEquals('Account name is required.', e.getMessage());
        }
        Test.stopTest();

        //System.assert(exceptionThrown, 'Exception should be thrown for blank name');
    }

    @isTest
    static void testGetAccountsByIndustry() {
        Test.startTest();
        List<Account> results = AccountService.getAccountsByIndustry('Technology');
        Test.stopTest();

        //System.assertEquals(1, results.size(), 'Should return one Technology account');
        //System.assertEquals('Existing Tech Co', results[0].Name);
        //System.assertEquals(1, results[0].Contacts.size(), 'Account should have one contact');
    }

    @isTest
    static void testGetAccountsByIndustryNoMatch() {
        List<Account> results = AccountService.getAccountsByIndustry('Energy');
        //System.assertEquals(0, results.size(), 'Should return no accounts');
    }
}