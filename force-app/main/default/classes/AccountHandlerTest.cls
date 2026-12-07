@isTest
public class AccountHandlerTest {
  @isTest
  static void testValidAccount() {
    Account acc = new Account(Name = 'Test Account');

    AccountHandler.validateAccount(acc);

    System.assertEquals('Account is Valid', acc.Description);
  }

  @isTest
  static void testBlankAccountName() {
    Account acc = new Account(Name = '');

    try {
      AccountHandler.validateAccount(acc);
      System.assert(false, 'Expected exception was not thrown.');
    } catch (IllegalArgumentException e) {
      System.assertEquals('Account Name cannot be blank.', e.getMessage());
    }
  }

  @isTest
  static void testIntentionalFailure() {
    Account acc = new Account(Name = 'Failure Account');

    AccountHandler.validateAccount(acc);

    // Intentionally incorrect expected value.
    System.assertEquals(
      'Wrong Description',
      acc.Description,
      'This test is expected to fail.'
    );
  }
}
