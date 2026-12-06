public with sharing class AccountService {
  public static Account createAccount(
    String name,
    String industry,
    String contactLastName
  ) {
    if (String.isBlank(name)) {
      throw new AccountServiceException('Account name is required.');
    }

    Account acc = new Account(Name = name, Industry = industry);
    insert acc;

    if (String.isNotBlank(contactLastName)) {
      Contact con = new Contact(LastName = contactLastName, AccountId = acc.Id);
      insert con;
    }

    return acc;
  }

  // Hereojewopfjewopfjpewojfewojfpoewj
// elkfnewkfnewknfew kfnewkfnewkfnewknf lefewlkfnwelknf
  // Hereojewopfjewopfjpewojfewojfpoewj
// elkfnewkfnewknfew kfnewkfnewkfnewknf lefewlkfnwelknf
  // Hereojewopfjewopfjpewojfewojfpoewj
// elkfnewkfnewknfew kfnewkfnewkfnewknf lefewlkfnwelknf
  // Hereojewopfjewopfjpewojfewojfpoewj
// elkfnewkfnewknfew kfnewkfnewkfnewknf lefewlkfnwelknf
  // Hereojewopfjewopfjpewojfewojfpoewj
// elkfnewkfnewknfew kfnewkfnewkfnewknf lefewlkfnwelknf
  public static List<Account> getAccountsByIndustry(String industry) {
    return [
      SELECT Id, Name, Industry, (SELECT Id, LastName FROM Contacts)
      FROM Account
      WHERE Industry = :industry
      ORDER BY Name
      LIMIT 100
    ];
  }

  public class AccountServiceException extends Exception {
  }
}
