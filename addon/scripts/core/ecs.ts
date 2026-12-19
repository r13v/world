export type EntityId = number

export interface ComponentKey<T> {
	readonly name: string
	readonly __phantom?: T
}

export function defineComponent<T>(name: string): ComponentKey<T> {
	return { name }
}

export type SystemFn = (world: EcsWorld, dtSeconds: number) => void

export class EcsWorld {
	#nextId: EntityId = 1
	readonly #entities = new Set<EntityId>()
	readonly #stores = new Map<string, Map<EntityId, unknown>>()
	readonly #systems: SystemFn[] = []

	createEntity(): EntityId {
		const id = this.#nextId
		this.#nextId += 1
		this.#entities.add(id)
		return id
	}

	destroyEntity(id: EntityId): void {
		this.#entities.delete(id)
		for (const store of this.#stores.values()) {
			store.delete(id)
		}
	}

	hasEntity(id: EntityId): boolean {
		return this.#entities.has(id)
	}

	set<T>(id: EntityId, key: ComponentKey<T>, value: T): void {
		if (!this.#entities.has(id)) {
			throw new Error(`ECS: cannot set ${key.name} on unknown entity ${id}`)
		}
		let store = this.#stores.get(key.name)
		if (!store) {
			store = new Map<EntityId, unknown>()
			this.#stores.set(key.name, store)
		}
		store.set(id, value)
	}

	get<T>(id: EntityId, key: ComponentKey<T>): T | undefined {
		return this.#stores.get(key.name)?.get(id) as T | undefined
	}

	has<T>(id: EntityId, key: ComponentKey<T>): boolean {
		return this.#stores.get(key.name)?.has(id) ?? false
	}

	remove<T>(id: EntityId, key: ComponentKey<T>): void {
		this.#stores.get(key.name)?.delete(id)
	}

	query<T>(key: ComponentKey<T>): [EntityId, T][] {
		const store = this.#stores.get(key.name)
		if (!store) {
			return []
		}
		const result: [EntityId, T][] = []
		for (const [id, value] of store.entries()) {
			result.push([id, value as T])
		}
		return result
	}

	addSystem(system: SystemFn): void {
		this.#systems.push(system)
	}

	tick(dtSeconds: number): void {
		for (const system of this.#systems) {
			system(this, dtSeconds)
		}
	}
}
