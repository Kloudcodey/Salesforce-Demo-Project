@isTest
public class CalculatorTest {
  @isTest
  static void testAddNumbers() {
    Calculator calc = new Calculator();

    Integer result = calc.addNumbers(10, 20);

    System.debug('Test Result: ' + result);
  }
}
