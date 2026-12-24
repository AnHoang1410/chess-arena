/**
 * Placeholder registration for the Variation category (In Development).
 * Future variants (such as anime-ability chess) will replace or extend this
 * via dedicated folders under ./src/variants/<variant-name>/.
 */

export const variationPlaceholderRegistration = {
  id: 'variation-suite',
  categoryId: 'variation',
  name: 'Variation',
  description: 'Experimental rule sets and custom piece abilities (coming in a future update).',
  status: 'in_development',
  modes: {
    ai: 'in_development',
    local: 'in_development',
    multiplayer: 'in_development',
  },
  createAdapter: null,
};
