# BMW Coding Guide

Локальное веб-приложение с пошаговыми чеклистами кодирования/прошивки BMW для владельца своего авто (DIY).

**Это отдельный проект.** Не связан с ta4ka / Flutter / TikTok-визиткой.

## Возможности

- Каталог сценариев (JSON в `data/jobs/`) — тон для **новичка** (куда кликнуть, что купить, куда положить файл)
- Умный поиск: разбирает **задачу + кузов + год** (и VIN → год), подставляет контекст в чеклист
- Примеры: «русский язык в M3 2017», «на F10 поменял фары на Full LED», «радар в капот удержание полос»
- Готовые: G42 RU, G42 ADAS/радар, **F8x M3/M4 RU**, **F10 Full LED**
- Много честных **заготовок** (CarPlay, АКБ, форсунки, карты/FSC, …) — статус «каркас»
- Покупки: ориентир цен, сайты (ESysUltra Online Services и др.), TokenMaster помечен мёртвым
- Справочник вендоров: `data/vendors.json`

## Запуск локально

Нужен любой статический HTTP-сервер (модули/`fetch` JSON не работают с `file://`).

```bash
cd /agent/repos/bmw-coding
python3 -m http.server 8765 --bind 127.0.0.1
```

Откройте: [http://127.0.0.1:8765/](http://127.0.0.1:8765/)

Альтернативы:

```bash
npx --yes serve -l 8765 .
# или
php -S 127.0.0.1:8765
```

## Структура

```
bmw-coding/
  index.html
  css/app.css
  js/app.js
  data/catalog.json
  data/jobs/*.json
  README.md
```

Новый сценарий: добавьте JSON в `data/jobs/` и запись в `data/catalog.json`.

## Тон / право

- Только DIY на **своей** машине
- Предупреждения о brick, АКБ, бэкапе FA, неверном target
- Без поощрения пиратства: TokenMaster-сервис закрыт; для Secure Coding — актуальные платные сервисы подписанных NCD / легитимные источники PSdZData

## Regression search

```bash
node scripts/regression-search.mjs
```

Проверяет: «прошить фары ф30»→F30, «фары F10 Full LED»→F10, «русский M3 2017»→F8x.

## Research

Заметки исследования: Project store → `internal/bmw-coding-research.md`.
