/**
 * Charts a grant script can see.
 * Hidden and deleted charts stay out. A chart also needs a download:
 * `isExternallyAvailable`, or a `dlLink` other than empty or the `removed` sentinel.
 */
export function sqlScriptLevel(alias = 'l'): string {
  const link = `${alias}.dlLink`;
  return `${alias}.isDeleted = 0 AND ${alias}.isHidden = 0 AND (IFNULL(${alias}.isExternallyAvailable, 0) = 1 OR (${link} IS NOT NULL AND ${link} <> '' AND ${link} <> 'removed'))`;
}
