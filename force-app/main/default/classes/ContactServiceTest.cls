@isTest
public class ContactServiceTest {
    
    @isTest
    static void testGetContactsByAccount() {
        
        Account acc = new Account(Name = 'Test Account');
        insert acc;
        
        Contact con1 = new Contact(
            FirstName = 'Adam',
            LastName = 'Doe',
            Email = 'adam@example.com',
            AccountId = acc.Id
        );
        
        Contact con2 = new Contact(
            FirstName = 'Tommy',
            LastName = 'Smith',
            Email = 'tommy@example.com',
            AccountId = acc.Id
        );
        
        insert new List<Contact>{ con1, con2 };
        
        Test.startTest();
        
        List<Contact> result = ContactService.getContactsByAccount(acc.Id);
        
        Test.stopTest();
        
       // System.assertEquals(2, result.size(), 'Should return two contacts');
       // System.assertEquals('John', result[0].FirstName);
    }
}
