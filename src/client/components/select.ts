import type { Option } from '../types';

/** Value of the "any" entry: a Select needs a real value, the filters use an empty string. */
export const ANY = '__any__';

export const toSelectOptions = (anyLabel: string, options: Option[]) => [
    { value: ANY, label: anyLabel },
    ...options.map((option) => ({ value: option.id, label: option.name })),
];

export const fromSelect = (value: string | number): string => (value === ANY ? '' : String(value));

export const toSelectValue = (value: string): string => value || ANY;

/** Marks the version or loader the server runs. */
export const withServerLabel = (options: string[], serverValue: string | null | undefined): Option[] =>
    options.map((id) => ({ id, name: id === serverValue ? `${id} (server)` : id }));
