public class AccountService {
    
    public static Id createAccount(String accountName) {
        Account acc = new Account(Name = accountName);
        insert acc;
        
        return acc.Id;
    }
}
