public class ContactService {
    
    public static List<Contact> getContactsByAccount(Id accountId) {
        
        List<Contact> contactList = [
            SELECT Id, FirstName, LastName, Email, AccountId
            FROM Contact
            WHERE AccountId = :accountId
        ];
        
        return contactList;
    }
}
