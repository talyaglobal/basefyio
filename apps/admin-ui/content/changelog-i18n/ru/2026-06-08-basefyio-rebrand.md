---
date: 2026-06-08
slug: basefyio-rebrand
title: "Встречайте basefyio — у нас новое название"
kind: feature
version: v2.0.0
summary: Kolaybase теперь называется basefyio. Новое имя, новый домен, та же мощная серверная платформа. Все команды CLI, SDK и API обновлены.
---

Мы рады сообщить, что **Kolaybase теперь называется basefyio**. Ребрендинг отражает наше стремление сделать разработку бэкенда лёгкой для разработчиков по всему миру.

---

## Что изменилось

### Новый домен

Все сервисы теперь находятся на **basefyio.com**:

- Панель управления: [app.basefyio.com](https://app.basefyio.com)
- API: [api.basefyio.com](https://api.basefyio.com)
- Сайт: [basefyio.com](https://basefyio.com)

### Новая команда CLI

Команда CLI `kb` сменилась на `basefyio` (или коротко `bf`):

```bash
basefyio login
basefyio init
basefyio link
basefyio status
basefyio db push
```

### Новый пакет SDK

SDK для JavaScript/TypeScript переименован:

```bash
npm install basefyio-js
```

```typescript
import { basefyioClient } from 'basefyio-js';

const client = new basefyioClient({
  projectId: 'your-project-id',
  anonKey: 'your-anon-key',
});
```

### Обновлённые переменные окружения

Префиксы всех переменных окружения изменились с `KOLAYBASE_*` на `BASEFYIO_*`:

| Было | Стало |
|--------|-------|
| `KOLAYBASE_API_URL` | `BASEFYIO_API_URL` |
| `KOLAYBASE_ANON_KEY` | `BASEFYIO_ANON_KEY` |
| `KOLAYBASE_SERVICE_KEY` | `BASEFYIO_SERVICE_KEY` |
| `KOLAYBASE_PROJECT_ID` | `BASEFYIO_PROJECT_ID` |
| `KOLAYBASE_DATABASE_URL` | `BASEFYIO_DATABASE_URL` |

---

## Что не изменилось

- **Ваши данные** — все базы данных, бакеты хранилища и realm аутентификации остались нетронутыми
- **Ваши API-ключи** — существующие ключи продолжают работать
- **Основные возможности** — всё работает так же, как раньше, только под новым именем

---

## Инструкция по переходу

1. **Обновите CLI**: выполните `npm install -g basefyio-cli`
2. **Обновите SDK**: замените `kolaybase-js` на `basefyio-js` в вашем `package.json`
3. **Обновите переменные окружения**: переименуйте `KOLAYBASE_*` в `BASEFYIO_*`
4. **Обновите импорты**: `KolaybaseClient` теперь называется `basefyioClient`
5. **Обновите закладки**: панель управления теперь на `app.basefyio.com`
