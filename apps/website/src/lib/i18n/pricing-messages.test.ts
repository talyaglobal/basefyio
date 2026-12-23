import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createTranslator } from "next-intl";
import { costSentence, type LaunchView } from "../launch-pricing-core.ts";
import { formatUsd } from "./numbers.ts";

/**
 * The cost answer of the pricing FAQ is one message with `select` branches. It must read as
 * `costSentence` composes it, with and without the launch prices and each live plan.
 */
const pricing = JSON.parse(readFileSync(new URL("../../../messages/en/pricing.json", import.meta.url), "utf8"));
const t = createTranslator({ locale: "en", messages: pricing, namespace: "faq.cost" as never }) as unknown as (
  key: string,
  values: Record<string, string | number>,
) => string;

test("the cost answer matches costSentence in every branch", () => {
  for (const active of [true, false])
    for (const listed of [true, false])
      for (const proUsd of [20, null]) {
        const view: LaunchView = { active, proRegularUsd: 45, enterpriseFromUsd: active ? 450 : 600, enterpriseRegularFromUsd: 600 };
        const free = listed ? "Free $0 (2 projects, 1 GB database, 1 GB file storage)" : "Free $0";
        const answer = t("answer", {
          free: listed ? "listed" : "unlisted",
          freePrice: "$0",
          count: listed ? 2 : 0,
          projects: listed ? "2" : "",
          database: listed ? "1 GB" : "",
          storage: listed ? "1 GB" : "",
          pro: proUsd === null ? "unlisted" : active ? "launch" : "regular",
          proPrice: proUsd === null ? "" : formatUsd(proUsd, "en"),
          proRegular: formatUsd(view.proRegularUsd, "en"),
          launch: active ? "active" : "over",
          enterprisePrice: formatUsd(view.enterpriseFromUsd, "en"),
          enterpriseRegular: formatUsd(view.enterpriseRegularFromUsd, "en"),
        });
        assert.equal(
          answer,
          `basefyio has three plans: ${costSentence(view, free, proUsd)}. Prices are in US dollars, exclude applicable taxes and are charged monthly; limits apply to the whole organization.`,
        );
      }
});
