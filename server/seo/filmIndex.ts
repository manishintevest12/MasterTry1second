/**
 * Shared, dependency-light registry of film pages that really rendered (path + when its prices were read).
 * Kept apart from filmPages.ts so the renderer, the sitemap and the city pages can read it WITHOUT importing the
 * search pipeline (that would create an import cycle through the orchestrator).
 */
export interface FilmEntry {
  path: string;
  citySlug: string;
  filmSlug: string;
  film: string;
  readAt: string;
  cheapest: number;
  seller: string;
}

const entries = new Map<string, FilmEntry>();

export function rememberFilm(e: FilmEntry): void {
  entries.set(`${e.citySlug}|${e.filmSlug}`, e);
}

export function forgetFilm(citySlug: string, filmSlug: string): void {
  entries.delete(`${citySlug}|${filmSlug}`);
}

export function cachedFilmPaths(): FilmEntry[] {
  return Array.from(entries.values()).sort((a, b) => (a.readAt < b.readAt ? 1 : -1));
}

export function filmsForCity(citySlug: string): FilmEntry[] {
  return cachedFilmPaths().filter((e) => e.citySlug === citySlug);
}
