import { ArrowRight, Plus, Trash2 } from "lucide-react";
import { Button, type ButtonVariant } from "@/ui/button";
import { Checkbox } from "@/ui/checkbox";
import { Field, Fieldset } from "@/ui/field";
import { Input } from "@/ui/input";
import { Radio } from "@/ui/radio";
import { Select } from "@/ui/select";
import { Switch } from "@/ui/switch";
import { Textarea } from "@/ui/textarea";
import { Group, SpecimenSection } from "../_components/specimen-section";
import type { Theme } from "../_components/theme-pair";

/** Draws the focus ring on a control that is not focused, so the static state can be compared. */
const DRAWN_FOCUS = "outline outline-2 outline-offset-2 outline-ring";

const VARIANTS: Array<{ variant: ButtonVariant; label: string; use: string }> = [
  { variant: "primary", label: "Create project", use: "The one thing the view asks for. At most one per view." },
  { variant: "secondary", label: "Export", use: "Every other action." },
  { variant: "ghost", label: "Cancel", use: "Toolbars and low-weight actions." },
  { variant: "destructive", label: "Delete table", use: "Only the confirming step of an irreversible action." },
];

const REGIONS = [
  { value: "eu-central", label: "eu-central (Falkenstein, Germany)" },
  { value: "other", label: "Other regions are not available", disabled: true },
];

export function ControlsSection() {
  return (
    <SpecimenSection
      id="controls"
      title="Controls"
      intro={
        <p>
          Heights 28, 32 (default) and 40px. The only edge of a control is the control-edge colour, at least 3:1
          against the ground; focus is a 2px cobalt ring outside the control. Use one primary button per view. Hover
          and pressed states are live: point at a control to see them, or press Tab to move the real focus ring.
        </p>
      }
    >
      {(theme: Theme) => (
        <>
          <Group title="Buttons" note="Default, focus (drawn), disabled.">
            <div className="flex flex-col gap-4">
              {VARIANTS.map(({ variant, label, use }) => (
                <div key={variant} className="flex flex-col gap-2 border-t border-border pt-3">
                  <p className="text-body-sm text-muted-foreground">
                    <span className="text-foreground">{variant}</span>: {use}
                  </p>
                  <div className="flex flex-wrap items-center gap-3">
                    <Button variant={variant}>{label}</Button>
                    <Button variant={variant} className={DRAWN_FOCUS} tabIndex={-1}>
                      {label}
                    </Button>
                    <Button variant={variant} disabled>
                      {label}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </Group>

          <Group title="Button sizes and icons" note="sm 28px, md 32px, lg 40px. Icons are 16px with a 1.5 stroke.">
            <div className="flex flex-wrap items-center gap-3">
              <Button size="sm" icon={Plus}>
                New table
              </Button>
              <Button size="md" icon={Plus}>
                New table
              </Button>
              <Button size="lg" iconEnd={ArrowRight}>
                Read the docs
              </Button>
              <Button variant="ghost" size="sm" icon={Trash2}>
                <span className="sr-only">Delete row</span>
              </Button>
              <Button variant="secondary" href="/docs">
                Rendered as a link
              </Button>
            </div>
          </Group>

          <Group title="Text fields" note="Label, hint above the control, error below it; all wired with aria-describedby.">
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              <Field label="Project name" hint="A hint says what the value is for or the format it takes.">
                {(p) => <Input {...p} placeholder="Placeholder text" />}
              </Field>
              <Field label="Focus (drawn)" hint="The same ring appears on the real focus.">
                {(p) => <Input {...p} defaultValue="orders-staging" className={DRAWN_FOCUS} tabIndex={-1} />}
              </Field>
              <Field label="Table name" error="An error says what is wrong and how to fix it.">
                {(p) => <Input {...p} defaultValue="Order Items" />}
              </Field>
              <Field label="Project ID" hint="Read-only: the value can be selected and copied.">
                {(p) => <Input {...p} mono readOnly defaultValue={`sample-${theme}-project-id`} />}
              </Field>
              <Field label="Database name" hint="Disabled: shown, not editable.">
                {(p) => <Input {...p} disabled defaultValue="app" />}
              </Field>
              <Field label="Region">{(p) => <Select {...p} options={REGIONS} defaultValue="eu-central" />}</Field>
              <Field label="Description" hint="A textarea grows downwards only." className="sm:col-span-2">
                {(p) => <Textarea {...p} rows={3} placeholder="What this project is for" />}
              </Field>
              <Field label="Size" required>
                {(p) => (
                  <Input {...p} size="sm" type="number" defaultValue={10} className="w-28" />
                )}
              </Field>
              <Field label="Search">
                {(p) => <Input {...p} size="lg" type="search" placeholder="Search tables" />}
              </Field>
            </div>
          </Group>

          <Group title="Choices">
            <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
              <Fieldset legend="Notifications">
                <Checkbox label="Unchecked" />
                <Checkbox label="Checked" defaultChecked />
                <Checkbox label="Disabled" disabled />
                <Checkbox label="Disabled, checked" disabled defaultChecked />
                <Checkbox label="With a hint" hint="A second line explains the setting." />
              </Fieldset>
              <Fieldset legend="Plan" hint="One option selected, one disabled.">
                <Radio name={`plan-${theme}`} value="free" label="Free" defaultChecked />
                <Radio name={`plan-${theme}`} value="pro" label="Pro" />
                <Radio name={`plan-${theme}`} value="business" label="Business" disabled />
              </Fieldset>
              <Fieldset legend="Restore into" error="Choose where to restore the backup.">
                <Radio name={`restore-${theme}`} value="new" label="A new project" aria-invalid />
                <Radio name={`restore-${theme}`} value="this" label="This project" aria-invalid />
              </Fieldset>
              <Fieldset legend="Switches" hint="A switch takes effect at once; there is no save step.">
                <Switch label="Off" />
                <Switch label="On" defaultChecked />
                <Switch label="Disabled" disabled />
                <Switch label="Disabled, on" disabled defaultChecked />
              </Fieldset>
              <Fieldset legend="Terms" error="Accept the terms to continue.">
                <Checkbox label="I accept the terms" aria-invalid />
              </Fieldset>
            </div>
          </Group>
        </>
      )}
    </SpecimenSection>
  );
}
