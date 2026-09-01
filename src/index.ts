export type QueryPrimitive = string;
export type QueryValue = QueryPrimitive | QueryPrimitive[] | undefined;
export type QueryObject = Record<string, QueryValue>;

export type WriteMode = 'push' | 'replace';

export interface QueryAdapter {
	readQuery(): QueryObject;
	writeQuery(query: QueryObject, mode?: WriteMode): void;
	subscribe?(onChange: () => void): () => void;
}

export interface FilterCodec<T> {
	parse(value: QueryValue): T;
	serialize(value: T): QueryValue;
}

export type FilterSchema<T extends Record<string, unknown>> = {
	[K in keyof T]: FilterCodec<T[K]>;
};

export type InferFilterValues<S extends Record<string, FilterCodec<unknown>>> = {
	[K in keyof S]: S[K] extends FilterCodec<infer V> ? V : never;
};

export function numberCodec(defaultValue: number): FilterCodec<number>;
export function numberCodec(defaultValue?: null): FilterCodec<number | null>;
export function numberCodec(defaultValue: number | null = null): FilterCodec<number | null> {
	return {
		parse(value) {
			if (value === undefined) return defaultValue;
			const first = Array.isArray(value) ? value[0] : value;
			if (first === '') return defaultValue;
			const n = Number(first);
			return Number.isNaN(n) ? defaultValue : n;
		},
		serialize(value) {
			if (value === null || value === undefined) return undefined;
			return String(value);
		},
	};
}

export function stringCodec(defaultValue: string): FilterCodec<string>;
export function stringCodec(defaultValue?: null): FilterCodec<string | null>;
export function stringCodec(defaultValue: string | null = null): FilterCodec<string | null> {
	return {
		parse(value) {
			if (value === undefined) return defaultValue;
			const first = Array.isArray(value) ? value[0] : value;
			const normalized = String(first).trim();
			return normalized === '' ? defaultValue : normalized;
		},
		serialize(value) {
			if (value === null || value === undefined || value === '') return undefined;
			return String(value);
		},
	};
}

export function booleanCodec(defaultValue: boolean): FilterCodec<boolean>;
export function booleanCodec(defaultValue?: null): FilterCodec<boolean | null>;
export function booleanCodec(defaultValue: boolean | null = null): FilterCodec<boolean | null> {
	return {
		parse(value) {
			if (value === undefined) return defaultValue;
			const first = Array.isArray(value) ? value[0] : value;
			const normalized = String(first).trim().toLowerCase();
			if (normalized === 'true') return true;
			if (normalized === 'false') return false;
			return defaultValue;
		},
		serialize(value) {
			if (value === null || value === undefined) return undefined;
			return value ? 'true' : 'false';
		},
	};
}

export function stringArrayCodec(defaultValue: string[] = []): FilterCodec<string[]> {
	return {
		parse(value) {
			if (value === undefined) return [...defaultValue];
			const source = Array.isArray(value) ? value : [value];
			return source.map(String).filter(Boolean);
		},
		serialize(value) {
			if (!Array.isArray(value) || value.length === 0) return undefined;
			return value.map(String);
		},
	};
}

export function numberArrayCodec(defaultValue: number[] = []): FilterCodec<number[]> {
	return {
		parse(value) {
			if (value === undefined) return [...defaultValue];
			const source = Array.isArray(value) ? value : [value];
			const out: number[] = [];
			for (const raw of source) {
				const normalized = String(raw).trim();
				if (normalized === '') continue;
				const n = Number(normalized);
				if (!Number.isNaN(n)) out.push(n);
			}
			return out;
		},
		serialize(value) {
			if (!Array.isArray(value) || value.length === 0) return undefined;
			return value.map(String);
		},
	};
}

export function jsonCodec<T extends Record<string, unknown> | null>(defaultValue: T = null as T): FilterCodec<T> {
	return {
		parse(value) {
			if (value === undefined) return defaultValue;
			const first = Array.isArray(value) ? value[0] : value;
			try {
				const parsed = JSON.parse(String(first));
				if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
					return parsed as T;
				}
				return defaultValue;
			} catch {
				return defaultValue;
			}
		},
		serialize(value) {
			if (value === null || value === undefined) return undefined;
			return JSON.stringify(value);
		},
	};
}

export function enumCodec<const T extends readonly (string | number)[]>(
	allowed: T,
	defaultValue: T[number],
): FilterCodec<T[number]> {
	const map = new Map(allowed.map(item => [String(item), item]));
	return {
		parse(value) {
			if (value === undefined) return defaultValue;
			const first = Array.isArray(value) ? value[0] : value;
			return map.get(String(first)) ?? defaultValue;
		},
		serialize(value) {
			return String(value);
		},
	};
}

export function bitCodec(defaultValue: 0 | 1 = 0): FilterCodec<0 | 1> {
	return enumCodec([0, 1] as const, defaultValue);
}

export function parseFilters<T extends Record<string, unknown>>(query: QueryObject, schema: FilterSchema<T>): T {
	const out = {} as T;
	(Object.keys(schema) as Array<keyof T>).forEach(key => {
		const codec = schema[key];
		out[key] = codec.parse(query[String(key)]);
	});
	return out;
}

function isFilterValueEqual(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (a === null || b === null) return false;
	if (Array.isArray(a) && Array.isArray(b)) {
		if (a.length !== b.length) return false;
		for (let i = 0; i < a.length; i += 1) {
			if (!isFilterValueEqual(a[i], b[i])) return false;
		}
		return true;
	}
	if (typeof a === 'object' && typeof b === 'object') {
		const aRecord = a as Record<string, unknown>;
		const bRecord = b as Record<string, unknown>;
		const aKeys = Object.keys(aRecord);
		const bKeys = Object.keys(bRecord);
		if (aKeys.length !== bKeys.length) return false;
		for (const key of aKeys) {
			if (!(key in bRecord)) return false;
			if (!isFilterValueEqual(aRecord[key], bRecord[key])) return false;
		}
		return true;
	}
	return false;
}

export function setFiltersFromQuery<T extends Record<string, unknown>>(
	query: QueryObject,
	filters: T,
	schema: FilterSchema<T>,
	options?: {
		keys?: Array<keyof T>;
		exclude?: Array<keyof T>;
		mutateOnlyChanged?: boolean;
	},
): boolean {
	let changed = false;
	const mutateOnlyChanged = options?.mutateOnlyChanged ?? true;

	let keys = Object.keys(schema) as Array<keyof T>;
	if (options?.keys) {
		keys = options.keys;
	} else if (options?.exclude && options.exclude.length > 0) {
		const excluded = new Set(options.exclude);
		keys = keys.filter(k => !excluded.has(k));
	}

	for (const key of keys) {
		const nextValue = schema[key].parse(query[String(key)]);
		if (mutateOnlyChanged && isFilterValueEqual(filters[key], nextValue)) continue;
		filters[key] = nextValue;
		changed = true;
	}

	return changed;
}

export function filtersToQuery<T extends Record<string, unknown>>(
	filters: T,
	schema: FilterSchema<T>,
	currentQuery: QueryObject = {},
	options?: {
		keys?: Array<keyof T>;
		exclude?: Array<keyof T>;
	},
): QueryObject {
	const out: QueryObject = { ...currentQuery };
	let keys = Object.keys(schema) as Array<keyof T>;
	if (options?.keys) {
		keys = options.keys;
	} else if (options?.exclude && options.exclude.length > 0) {
		const excluded = new Set(options.exclude);
		keys = keys.filter(k => !excluded.has(k));
	}

	keys.forEach(key => {
		const codec = schema[key];
		const encoded = codec.serialize(filters[key]);
		const name = String(key);
		if (encoded === undefined) {
			delete out[name];
		} else {
			out[name] = encoded;
		}
	});

	return out;
}

export function clearQuery(
	currentQuery: QueryObject,
	options?: {
		keys?: string[];
		exclude?: string[];
	},
): QueryObject {
	const out: QueryObject = { ...currentQuery };
	let keys = Object.keys(out);
	if (options?.keys && options.keys.length > 0) {
		keys = options.keys;
	} else if (options?.exclude && options.exclude.length > 0) {
		const excluded = new Set(options.exclude);
		keys = keys.filter(k => !excluded.has(k));
	}

	keys.forEach(key => {
		delete out[key];
	});

	return out;
}

function queryValuesEqual(a: QueryValue, b: QueryValue): boolean {
	if (a === b) return true;
	if (a === undefined || b === undefined) return false;
	if (Array.isArray(a) && Array.isArray(b)) {
		if (a.length !== b.length) return false;
		for (let i = 0; i < a.length; i += 1) {
			if (a[i] !== b[i]) return false;
		}
		return true;
	}
	return false;
}

export function isQueryEqual(a: QueryObject, b: QueryObject): boolean {
	const aKeys = Object.keys(a);
	const bKeys = Object.keys(b);
	if (aKeys.length !== bKeys.length) return false;
	for (const key of aKeys) {
		if (!(key in b)) return false;
		if (!queryValuesEqual(a[key], b[key])) return false;
	}
	return true;
}

export function createFilterSync<T extends Record<string, unknown>>(adapter: QueryAdapter, schema: FilterSchema<T>) {
	return {
		getFilters(): T {
			return parseFilters(adapter.readQuery(), schema);
		},
		setFilters(
			next: Partial<T>,
			options?: {
				mode?: WriteMode;
				keys?: Array<keyof T>;
				exclude?: Array<keyof T>;
			},
		): void {
			const currentQuery = adapter.readQuery();
			const currentFilters = parseFilters(currentQuery, schema);
			const merged = { ...currentFilters, ...next } as T;
			const nextQuery = filtersToQuery(merged, schema, currentQuery, {
				keys: options?.keys,
				exclude: options?.exclude,
			});
			if (isQueryEqual(currentQuery, nextQuery)) return;
			adapter.writeQuery(nextQuery, options?.mode);
		},
		replaceFilters(
			filters: T,
			options?: {
				mode?: WriteMode;
				keys?: Array<keyof T>;
				exclude?: Array<keyof T>;
			},
		): void {
			const currentQuery = adapter.readQuery();
			const nextQuery = filtersToQuery(filters, schema, currentQuery, {
				keys: options?.keys,
				exclude: options?.exclude,
			});
			if (isQueryEqual(currentQuery, nextQuery)) return;
			adapter.writeQuery(nextQuery, options?.mode);
		},
		clear(options?: { mode?: WriteMode; keys?: string[]; exclude?: string[] }): void {
			const currentQuery = adapter.readQuery();
			const nextQuery = clearQuery(currentQuery, {
				keys: options?.keys,
				exclude: options?.exclude,
			});
			if (isQueryEqual(currentQuery, nextQuery)) return;
			adapter.writeQuery(nextQuery, options?.mode);
		},
		subscribe(listener: (filters: T) => void): () => void {
			if (!adapter.subscribe) {
				return () => undefined;
			}
			return adapter.subscribe(() => {
				listener(parseFilters(adapter.readQuery(), schema));
			});
		},
	};
}
