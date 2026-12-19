# World — планеты в Minecraft Bedrock

Модификация для **Minecraft Bedrock Edition 26.x** с реалистичными планетами.
На первом этапе проект включает Землю (реальные континенты, рельеф, биомы, небольшие города и достопримечательности) и Луну. На следующих этапах добавляются другие планеты, мобы, блоки и структуры.

## Как это устроено

Проект объединяет два компонента:

1. **Add-On (`addon/`)** — Behavior Pack, Resource Pack и TypeScript Script API (`@minecraft/server` 2.x).
   - Игровая логика построена на чистом **ECS-ядре** (`addon/scripts/core/`), отделённом от API Minecraft тонким адаптером (`addon/scripts/bedrock/`).
   - Космические полёты используют двухслойную модель: плоская блочная поверхность планеты ↔ пустое измерение Орбиты с 3D-сферами планет и посадкой по координатам `(lat, lon)`.
2. **Генератор мира (`tools/worldgen/`)** — офлайн-инструмент на **Go**, который собирает мир `.mcworld` (формат Bedrock LevelDB) из реальных карт высот, биомов и схем построек.

Разработка идёт итеративно: сначала технические спайки и мини-полигон (тестовый регион Земли + участок Луны), затем масштабирование на всю Землю и новые планеты.

## Документация

- [docs/status.md](docs/status.md) — текущая веха, принятые решения и следующий шаг.
- [docs/roadmap.md](docs/roadmap.md) — пошаговый план работ (вехи M0–M6).
- [docs/bedrock-platform.md](docs/bedrock-platform.md) — возможности и ограничения Minecraft Bedrock `26.x` для моддинга.
- [docs/architecture.md](docs/architecture.md) — архитектура ECS-ядра, Орбиты и генератора мира.
- [docs/glossary.md](docs/glossary.md) — единый глоссарий терминов проекта.
- [AGENTS.md](AGENTS.md) — правила работы в репозитории для LLM-агентов.

## Требования к окружению и задачи `mise`

Версии тулчейнов (`node`, `pnpm`, `go`, `golangci-lint`), автосинхронизация зависимостей (`[deps.pnpm]`) и задачи проекта зафиксированы в [mise.toml](mise.toml) и `mise.lock`.

- **Minecraft Bedrock Edition `26.x`** (Windows; локально на macOS тестируется через `~/Games/bedrock-mac/`).
- **mise** — установка тулчейнов (`mise install`) и запуск задач (`mise tasks`).
- **Blockbench** — 3D-модели (`.geo.json`) и текстуры.

Основные задачи:

```bash
mise tasks                  # список всех задач проекта
mise run verify             # полная проверка: tsc + Biome + Knip + тесты TS/Go + golangci-lint + mct validate
mise run worldgen:earth     # сборка полной Земли (8 достопримечательностей) + Луна + Марс -> dist/worlds/earth-moon-mars.mcworld
mise run worldgen:polygon   # сборка компактного тестового мира -> dist/worlds/polygon-japan-moon.mcworld
mise run addon:deploy       # сборка и копирование BP/RP в локальный Bedrock
mise run check:changed      # быстрая проверка Biome по изменённым файлам
mise run check:fix          # автоисправление форматирования и импортов через Biome
```
