"use client";

import { useEffect, useState } from "react";
import { regionForTimeZone, type PrivacyRegion } from "@/lib/privacy-region";

/** The visitor's region once the page runs in the browser; null on the server and elsewhere. */
export function usePrivacyRegion(): PrivacyRegion | null {
  const [region, setRegion] = useState<PrivacyRegion | null>(null);
  useEffect(() => {
    setRegion(regionForTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone));
  }, []);
  return region;
}
