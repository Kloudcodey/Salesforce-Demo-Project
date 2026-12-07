public class AccountHandler {
  public static void validateAccount(Account acc) {
    if (acc.Name == null || acc.Name.trim() == '') {
      throw new IllegalArgumentException('Account Name cannot be blank.');
    }

    acc.Description = 'Account is Valid';
  }
}
