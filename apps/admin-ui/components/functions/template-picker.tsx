'use client';

import { useTranslations } from 'next-intl';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { FUNCTION_TEMPLATES, getTemplate, templateSecretsHint } from '@/lib/function-templates';

export function TemplatePicker({ id, value, onChange }: { id: string; value: string; onChange: (templateId: string) => void }) {
  const t = useTranslations('functions');
  const template = getTemplate(value);
  // The names and descriptions live in the catalog; a template it does not know yet shows the generated English.
  const title = (id: string, english: string) => (t.has(`templates.${id}.title` as never) ? t(`templates.${id}.title` as never) : english);
  const secretsHint = templateSecretsHint(template, useTranslations('functions.templatePicker'));
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{t('templatePicker.label')}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id}><SelectValue /></SelectTrigger>
        <SelectContent>
          {FUNCTION_TEMPLATES.map((item) => <SelectItem key={item.id} value={item.id}>{title(item.id, item.title)}</SelectItem>)}
        </SelectContent>
      </Select>
      <p className="text-sm text-muted-foreground">{t.has(`templates.${template.id}.description` as never) ? t(`templates.${template.id}.description` as never) : template.description}</p>
      <p className="text-sm text-muted-foreground">
        {t('templatePicker.access', { mode: t(`authMode.${template.authMode}.label`) })}{secretsHint ? ` ${secretsHint}` : ''}
      </p>
    </div>
  );
}
