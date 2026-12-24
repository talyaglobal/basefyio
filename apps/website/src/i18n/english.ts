/**
 * The English source, one file per namespace: messages/en/<namespace>.json. A new namespace is one
 * import and one entry here; its keys are typed from then on (types.d.ts). Server only: importing
 * this file from a client component would ship every catalog to the browser.
 */
import about from "../../messages/en/about.json";
import careers from "../../messages/en/careers.json";
import cliConnect from "../../messages/en/cliConnect.json";
import content from "../../messages/en/content.json";
import docs from "../../messages/en/docs.json";
import enterprise from "../../messages/en/enterprise.json";
import errors from "../../messages/en/errors.json";
import home from "../../messages/en/home.json";
import language from "../../messages/en/language.json";
import legal from "../../messages/en/legal.json";
import llms from "../../messages/en/llms.json";
import meta from "../../messages/en/meta.json";
import pricing from "../../messages/en/pricing.json";
import service from "../../messages/en/service.json";
import shell from "../../messages/en/shell.json";
import startupGuide from "../../messages/en/startupGuide.json";
import status from "../../messages/en/status.json";
import ui from "../../messages/en/ui.json";

export const ENGLISH = { about, careers, cliConnect, content, docs, enterprise, errors, home, language, legal, llms, meta, pricing, service, shell, startupGuide, status, ui };
