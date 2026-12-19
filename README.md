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

## Требования к окружению и проверки

Версии тулчейнов (`node`, `pnpm`, `go`, `golangci-lint`) зафиксированы в [mise.toml](mise.toml).

- **Minecraft Bedrock Edition `26.x`** — запуск и проверка сборок.
- **mise** — установка тулчейнов (`mise install`).
- **pnpm** — зависимости и скрипты TypeScript (`pnpm install`).
- **Blockbench** — 3D-модели (`.geo.json`) и текстуры.

Основные команды проверки:

```bash
mise run lint       # TypeScript (tsc + Biome + Knip) и Go (golangci-lint)
pnpm run check:fix  # автоисправление форматирования и импортов через Biome
```
