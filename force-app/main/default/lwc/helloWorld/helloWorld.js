import { LightningElement } from "lwc";

export default class HelloWorld extends LightningElement {
  message = "Welcome to Lightning Web Components!";

  handleClick() {
    this.message = "Button Clicked Successfully!";
  }
}
