---

kind: idea
worth: later
where: addon/packs/BP/entities/rocket.json
added: 2026-12-19
source: drive 20261219-1953-m4-flight-cycle, main @ fc2bd54
---

# Развёрнутую ракету нельзя подобрать обратно, а предметы полёта не тратятся в Survival

**Идея.** Добавить подбор `world:rocket` обратно в `world:rocket_placer` (например, по sneak-взаимодействию), а также рецепты крафта и расход предметов для режима Survival.

**Зачем это нужно.** В режиме Survival игрок сейчас не может убрать ошибочно поставленную неуязвимую ракету без запуска, а один предмет `world:rocket_placer` позволяет спавнить ракеты бесконечно.

**Доказательства.** `addon/packs/BP/entities/rocket.json` задаёт `minecraft:persistent: {}` и `deals_damage: "no"`; `addon/scripts/bedrock/main.ts` не списывает `world:rocket_placer` при `itemUse`.

**Почему отложено.** Крафт, ресурсы и баланс Survival относятся к вехе M6; на этапе M4 бесконечный спавнер упрощает тестирование цикла полёта.
