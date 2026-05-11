# Buddha Chat v3 Clean MVP

Чистый MVP веб/PWA-мессенджера: чаты, поиск по username, настройки, push-уведомления, глобальная логика входящего звонка и WebRTC-аудиозвонки.

## Что есть

- Нижняя навигация: **Чаты / Поиск / Настройки**
- Вход и регистрация по invite-коду
- Автосоздание тестовых пользователей
- Поиск пользователя по username
- Личные чаты
- Realtime-сообщения через Socket.IO
- Непрочитанные сообщения
- Онлайн/оффлайн
- Удаление сообщения у себя / у всех
- Очистить чат у себя
- Удалить чат у себя / у всех
- PWA под iPhone
- Web Push для сообщений и входящих звонков
- Входящий звонок поверх любого экрана
- WebRTC-аудиозвонки
- TURN можно подключить через `.env`

## Тестовые данные

При первом запуске создаются:

```txt
Buddha / 61
user2 / 123456
```

Invite-код по умолчанию:

```txt
FAMILY2026
```

## Быстрый запуск на ноутбуке

Нужен Node.js 20+.

```bash
npm install
cp .env.example .env
npm run dev
```

Открыть:

```txt
http://localhost:3000
```

Для теста двух пользователей:

- обычное окно браузера: `Buddha / 61`
- инкогнито: `user2 / 123456`

## Важное про iPhone/PWA

1. Открыть сайт в Safari.
2. Нажать **Поделиться**.
3. Выбрать **На экран «Домой»**.
4. Открыть приложение с иконки.
5. В настройках Buddha Chat нажать **Включить уведомления**.

Web Push на iPhone нормально работает именно для PWA, добавленной на экран Домой.

## Важное про звонки

Веб/PWA не может показать системный экран входящего iPhone-звонка как Telegram/WhatsApp. Для этого нужен нативный iOS-клиент с PushKit + CallKit.

В этом MVP сделано так:

- если пользователь онлайн — появляется overlay входящего звонка поверх любого экрана;
- если PWA закрыта — отправляется push “Входящий звонок”;
- пользователь нажимает push → открывается PWA → показывается входящий звонок;
- звонок идёт через WebRTC.

Для стабильных звонков iPhone ↔ iPhone в разных сетях почти всегда нужен TURN-сервер.

## Переменные окружения

Минимум:

```env
PORT=3000
SESSION_SECRET=change-this-to-a-long-random-secret
INVITE_CODE=FAMILY2026
ADMIN_USERNAME=Buddha
ADMIN_PASSWORD=61
```

Для стабильных push-уведомлений после redeploy лучше указать постоянные VAPID-ключи:

```env
VAPID_PUBLIC_KEY=...
VAPID_PRIVATE_KEY=...
VAPID_SUBJECT=mailto:you@example.com
```

Если не указать, сервер сам создаст ключи в `data/vapid.json`. Для локального теста нормально.

Для звонков через TURN:

```env
TURN_URL=turn:your-domain.com:3478
TURN_USERNAME=your_user
TURN_CREDENTIAL=your_password
```

## Деплой на Render через GitHub

1. Распакуй архив.
2. Создай новый репозиторий на GitHub.
3. Загрузи **содержимое папки** проекта в корень репозитория. В корне должны лежать:

```txt
server.js
package.json
README_RU.md
public/
data/
uploads/
.env.example
```

4. В Render нажми **New + → Web Service**.
5. Подключи GitHub-репозиторий.
6. Настройки:

```txt
Runtime: Node
Build Command: npm install --include=dev --no-audit --no-fund
Start Command: node server.js
```

7. Environment Variables:

```txt
NODE_VERSION=20
SESSION_SECRET=любой-длинный-секрет
INVITE_CODE=FAMILY2026
ADMIN_USERNAME=Buddha
ADMIN_PASSWORD=61
```

8. Нажми **Deploy**.
9. Открой ссылку вида:

```txt
https://your-app.onrender.com
```

## Render Free ограничения

- Бесплатный Render может засыпать.
- Файл данных `data/app.json` на бесплатном окружении может не быть постоянным при пересборках/перезапусках, если не подключён persistent disk.
- Для долгого использования лучше Render Disk или PostgreSQL. В этом MVP хранение сделано простым файловым, без нативных SQLite-зависимостей, чтобы проще запускалось на Render.

Для чистого теста MVP этого достаточно.
