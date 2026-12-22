import gameConfig from '../../resources/gameConfig.json';

const games = gameConfig as Record<string, { label: string }>;

/** Display name of a game of `resources/gameConfig.json`; the key itself when unknown. */
export const gameLabel = (game: string): string => games[game]?.label ?? game;
