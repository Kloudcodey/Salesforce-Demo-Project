@isTest
public class AccountServiceTest {
    
    @isTest
    static void testCreateAccount() {
        
        Test.startTest();
        
        Id accountId = AccountService.createAccount('Test Account');
        
        Test.stopTest();
        
        Account acc = [
            SELECT Id, Name
            FROM Account
            WHERE Id = :accountId
        ];
        
        //System.assertEquals('Test Account', acc.Name, 'Account name should match');
        //System.assertNotEquals(null, acc.Id, 'Account should be created successfully');
    }
}
