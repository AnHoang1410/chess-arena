/**
 * VariantRegistry: single place to register chess modes and future variants
 * (e.g., anime ability chess) without changing the board or core UI.
 */

export class VariantRegistry {
  constructor() {
    this._categories = new Map();
    this._variants = new Map();
  }

  registerCategory({ id, name, description, status = 'ready', order = 100 }) {
    this._categories.set(id, { id, name, description, status, order });
  }

  registerVariant(variantSpec) {
    if (!variantSpec?.id || !variantSpec?.categoryId) {
      throw new Error('Variant registration requires id and categoryId.');
    }
    this._variants.set(variantSpec.id, {
      status: 'ready',
      modes: {
        ai: 'ready',
        local: 'ready',
        multiplayer: 'in_development',
      },
      ...variantSpec,
    });
  }

  getCategories() {
    return Array.from(this._categories.values()).sort((a, b) => a.order - b.order);
  }

  getVariantsByCategory(categoryId) {
    return Array.from(this._variants.values()).filter((v) => v.categoryId === categoryId);
  }

  getVariant(id) {
    return this._variants.get(id) || null;
  }

  getNavigationTree() {
    return this.getCategories().map((cat) => ({
      ...cat,
      variants: this.getVariantsByCategory(cat.id),
    }));
  }
}

export const variantRegistry = new VariantRegistry();
