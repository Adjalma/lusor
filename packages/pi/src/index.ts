import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerAccount } from "./account.ts";
import { registerAppData } from "./app-data.ts";
import { registerPhones } from "./phones.ts";

export default function lusorPhoneUse(pi: ExtensionAPI): void {
  registerPhones(pi);
  registerAppData(pi);
  registerAccount(pi);
}
