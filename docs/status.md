# Текущее состояние проекта

Обновляйте этот файл в конце каждой рабочей сессии (5–15 строк). Новая сессия начинает работу с чтения `AGENTS.md` и этого файла.

## Статус

- **Текущая веха:** M6 — Контент-пак: 5 планет (Земля, Луна, Марс, Венера, Юпитер), Пульт навигации UI, 3 кастомные руды + крафт, 3 планетарных моба и git-хуки `mise`
- **Следующая веха:** M7 — Проверка M6 в живом клиенте и дальнейшее развитие (топливо, орбитальная станция, новые тела)
- **Целевая версия платформы:** Minecraft Bedrock Edition `26.x` для Windows (локальный тестовый клиент: `1.26.6501.0` / `26.65` через `~/Games/bedrock-mac/`)

## Принятые решения

- **Платформа:** Minecraft Bedrock Add-On (TypeScript ECS + `@minecraft/server@2.11.0` + `@minecraft/server-ui@2.3.0` + BP/RP) + офлайн-генератор мира `.mcworld` на Go.
- **Космос и шарообразные планеты:** двухслойная модель `Поверхность ↔ Орбита` с 3D-сферами 5 планет в пустом измерении `world:orbit`, проекцией `(x, z) <-> (lat, lon)` и наведением через Flight Computer.
- **Пульт навигации (`world:space_remote`):** выдаётся автоматически при первом входе, через `/world:kit` и крафт; открывает многоэкранное меню `@minecraft/server-ui@2.3.0` (планеты, 12 достопримечательностей и баз, посадка по `(lat, lon)`, ракета/набор, статус среды).
- **Пять играбельных планет:** Земля (`minecraft:overworld`, `6×` масштаб `12288×6144` на `zoom=5`, кусочно-плавная кривая высот, 12 достопримечательностей + 57 городов-деревень по всем континентам), Луна (`world:moon`, `1000`, `0.165g`), Марс (`world:mars`, `1002`, `0.38g`, `world:mars_fog`), Венера (`world:venus`, `1003`, `0.9g`, `world:venus_fog`, лава, термоурон без скафандра) и Юпитер (`world:jupiter`, `1004`, `2.5g`, `world:jupiter_fog`, парящая станция Cloud City + облачные острова).
- **Кастомные руды, крафт и мобы:** 3 руды-блока (`world:lunar_titanium_ore`, `world:mars_crimson_ore`, `world:venus_sulfur_ore`) вшиваются прямо в LevelDB чанки генератором Go (`world.CustomBlock`), 6 рецептов верстака/печи и 3 уникальных 3D-моба (`world:lunar_walker`, `world:mars_stalker`, `world:venus_wisp`) с контролируемым спавном.
- **Линтеры, тесты и git-хуки:** `mise.toml` + `mise.lock` + `[deps.pnpm]`, `mise run verify` (`tsc`, Biome, Knip, `28` TS-тестов включая контрактные инварианты паков, `golangci-lint`, Go round-trip тесты 5 измерений + руд, `mct validate`), `mise run hooks:install` ставит `.git/hooks/pre-commit` (`typecheck` + `biome` + `knip` + `golangci-lint`).
- **Локальное тестирование:** Windows Bedrock (`26.65`) запускается локально через `~/Games/bedrock-mac/`; GDK-папка общих паков находится в `bottles/Bedrock-Standalone/drive_c/users/<user>/AppData/Roaming/Minecraft Bedrock/Users/Shared/games/com.mojang`.

## Следующий шаг

Открыть `dist/worlds/earth-moon-mars.mcworld` в локальном клиенте Bedrock (`~/Games/bedrock-mac/`), проверить автовыдачу **Пульта навигации** (`world:space_remote`), перелёты на Венеру (`world:venus`) и Юпитер (`world:jupiter`, `2.5g`), добычу 3 кастомных руд, рецепты крафта и 3D-мобов.

## Открытые вопросы

- Приоритет контента для M7: топливная экономика ракет, орбитальная станция на `world:orbit`, Европа/Сатурн или кастомные звуки.
