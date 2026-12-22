import { Badge } from "@/ui/badge";
import { Heading } from "@/ui/heading";
import { StatusLabel } from "@/ui/status-label";
import { Group, SpecimenSection } from "../_components/specimen-section";

export function StatusSection() {
  return (
    <SpecimenSection
      id="status"
      title="Status"
      intro={
        <p>
          A badge is a short state word with a tinted fill; the word carries the meaning and the colour repeats it.
          A status label marks how available a documented feature is, in outline only.
        </p>
      }
    >
      {() => (
        <>
          <Group title="Badge" note="success, warning, danger, neutral. 4px radius, 12/16 at weight 500.">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="success">Active</Badge>
              <Badge tone="warning">Paused</Badge>
              <Badge tone="danger">Failed</Badge>
              <Badge tone="neutral">Draft</Badge>
            </div>
          </Group>
          <Group title="Status label" note="Beside a docs heading or in a reference table.">
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <StatusLabel kind="preview" />
                <StatusLabel kind="opt-in" />
                <StatusLabel kind="plan-bound" plans="Pro and Enterprise" />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Heading level={4} size="doc-h3">
                  A docs heading
                </Heading>
                <StatusLabel kind="preview" />
              </div>
            </div>
          </Group>
        </>
      )}
    </SpecimenSection>
  );
}
