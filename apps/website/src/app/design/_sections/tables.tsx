import { Badge, type BadgeTone } from "@/ui/badge";
import { Table, TBody, THead, Td, Th, Tr } from "@/ui/table";
import { Group, SpecimenSection } from "../_components/specimen-section";
import { SAMPLE_SOURCE } from "../_lib/sample";

interface OrderRow {
  id: string;
  customer: string;
  status: { label: string; tone: BadgeTone };
  items: number;
  total: string;
  created: string;
}

/** Invented rows of an invented table: they show the layout, not anything basefyio returned. */
const ORDERS: OrderRow[] = [
  { id: "ord_7f3k2m", customer: "Aylin Demir", status: { label: "Paid", tone: "success" }, items: 3, total: "128.40", created: "2026-12-14 09:12" },
  { id: "ord_7f3k2n", customer: "Mehmet Kaya", status: { label: "Pending", tone: "warning" }, items: 1, total: "19.00", created: "2026-12-14 09:20" },
  { id: "ord_7f3k2p", customer: "Elif Şahin", status: { label: "Refunded", tone: "neutral" }, items: 12, total: "1,046.75", created: "2026-12-14 10:03" },
  { id: "ord_7f3k2q", customer: "Can Öztürk", status: { label: "Failed", tone: "danger" }, items: 2, total: "64.10", created: "2026-12-14 10:41" },
  { id: "ord_7f3k2r", customer: "Zeynep Güler", status: { label: "Paid", tone: "success" }, items: 7, total: "411.00", created: "2026-12-14 11:15" },
];

const HEIGHTS = [
  { name: "control-xs", px: 24, use: "Inline controls inside a dense table row." },
  { name: "control-sm", px: 28, use: "Toolbars, the copy button of a code block, secondary actions beside a heading." },
  { name: "control", px: 32, use: "The default for every button, input and select." },
  { name: "control-lg", px: 40, use: "The main action of a marketing page; tabs." },
];

export function TablesSection() {
  return (
    <SpecimenSection
      id="tables"
      title="Tables"
      intro={
        <p>
          A 1.5px ink rule on top, hairlines between rows, no vertical rules, no zebra stripes, square corners.
          Numeric columns align right with tabular numerals. Wide tables scroll sideways inside their own region.
        </p>
      }
    >
      {() => (
        <>
          <Group title="Data table" note="13/20 text, 32px rows.">
            <Table caption="Orders, most recent last" density="compact" source={SAMPLE_SOURCE}>
              <THead>
                <Tr>
                  <Th>ID</Th>
                  <Th>Customer</Th>
                  <Th>Status</Th>
                  <Th numeric>Items</Th>
                  <Th numeric>Total (EUR)</Th>
                  <Th numeric>Created (UTC)</Th>
                </Tr>
              </THead>
              <TBody>
                {ORDERS.map((o) => (
                  <Tr key={o.id}>
                    <Td mono>{o.id}</Td>
                    <Td className="whitespace-nowrap">{o.customer}</Td>
                    <Td>
                      <Badge tone={o.status.tone}>{o.status.label}</Badge>
                    </Td>
                    <Td numeric>{o.items}</Td>
                    <Td numeric>{o.total}</Td>
                    <Td numeric>{o.created}</Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          </Group>

          <Group title="Prose table" note="16/26 text, top-aligned, for tables inside long text.">
            <Table caption="Control heights" density="prose">
              <THead>
                <Tr>
                  <Th>Token</Th>
                  <Th numeric>Height</Th>
                  <Th>Use</Th>
                </Tr>
              </THead>
              <TBody>
                {HEIGHTS.map((h) => (
                  <Tr key={h.name}>
                    <Td mono className="whitespace-nowrap">
                      {h.name}
                    </Td>
                    <Td numeric>{h.px} px</Td>
                    <Td>{h.use}</Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          </Group>
        </>
      )}
    </SpecimenSection>
  );
}
