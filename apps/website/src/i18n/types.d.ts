import type language from "../../messages/en/language.json";

declare module "next-intl" {
  /** Message keys are checked against the English catalogs. */
  interface AppConfig {
    Messages: { language: typeof language };
  }
}
