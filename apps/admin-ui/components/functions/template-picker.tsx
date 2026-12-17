'use client';

import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { AUTH_MODE_LABEL } from '@/lib/functions';
import { FUNCTION_TEMPLATES, getTemplate, templateSecretsHint } from '@/lib/function-templates';

export function TemplatePicker({ id, value, onChange }: { id: string; value: string; onChange: (templateId: string) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>Template</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id}><SelectValue /></SelectTrigger>
        <SelectContent>
          {FUNCTION_TEMPLATES.map((t) => <SelectItem key={t.id} value={t.id}>{t.title}</SelectItem>)}
        </SelectContent>
      </Select>
      <p className="text-sm text-muted-foreground">{getTemplate(value).description}</p>
      <p className="text-sm text-muted-foreground">
        Access: {AUTH_MODE_LABEL[getTemplate(value).authMode]}.{templateSecretsHint(getTemplate(value)) ? ` ${templateSecretsHint(getTemplate(value))}` : ''}
      </p>
    </div>
  );
}
