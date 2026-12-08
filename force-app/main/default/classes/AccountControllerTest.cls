@isTest
public class AccountControllerTest {

    @isTest
    static void testGetAccounts() {

        // Create test Account
        Account acc = new Account(
            Name = 'Test Account'
        );

        insert acc;

        // Execute Apex method
        Test.startTest();

        List<Account> result =
            AccountController.getAccounts();

        Test.stopTest();

    }
}
