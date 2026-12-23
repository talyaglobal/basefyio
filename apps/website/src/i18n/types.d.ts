declare module "next-intl" {
  /** Message keys are checked against the English catalogs. */
  interface AppConfig {
    Messages: typeof import("./english").ENGLISH;
  }
}

export {};
