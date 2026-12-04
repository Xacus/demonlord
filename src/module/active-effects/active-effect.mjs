export default class DLActiveEffect extends foundry.documents.ActiveEffect {
  /**
   * Handle expiration logic for custom expiry events
   * @param {*} event
   * @param {*} context
   * @returns
   * @inheritdoc
   */
  isExpiryEvent(event, context) {
    // Special handling "1 Round" duration -> Demon Lord page 113
    if (this.duration.value === 1 && this.duration.units === 'rounds') {
      if (event === 'roundEnd' && context.combat.round >= this.start.round + 1) return true
      else return false
    }

    if (event === 'roundEnd' && this.duration.expiry === 'nextRoundEnd') return this.start.round + 1 <= game.combat.round - 1
    const newEvents = new Set(Object.keys(CONFIG.ActiveEffect.expiryEvents))

    if (!newEvents.has(event) || !newEvents.has(this.duration.expiry)) return super.isExpiryEvent(event, context)

    switch (event) {
      case 'turnStartSource':
        if (this.start.round === null) this.start.round = 1
        return this.origin?.startsWith(context.origin) && event === this.duration.expiry && context.combat.round >= this.start.round + 1

      case 'turnEndSource':
        if (this.start.round === null) this.start.round = 1
        if (this.start.turn === null) this.start.turn = 1
        if (context.combat.round === this.start.round) return false
        return this.origin?.startsWith(context.origin) && event === this.duration.expiry

      case 'nextAttackRoll':
        return this.actor.uuid === context.actorUuid && event === this.duration.expiry

      case 'nextChallengeRoll':
        return this.actor.uuid === context.actorUuid && event === this.duration.expiry

      case 'nextD20Roll':
        return this.actor.uuid === context.actorUuid && event === this.duration.expiry

      case 'nextDamageRoll':
        return this.actor.uuid === context.actorUuid && event === this.duration.expiry

      case 'restComplete':
        return this.actor.uuid === context.actorUuid && event === this.duration.expiry

      case 'takesDamage':
        return this.actor.uuid === context.actorUuid && event === this.duration.expiry
    }
  }

  /** @override */
  async _preCreate(data, options, user) {
    await super._preCreate(data, options, user);

    if (game.settings.get('demonlord', 'resolveFormulaeInActiveEffects')) {
    // Resolve dice roll formulae in changes
      if (this.parent instanceof Actor && !this.disabled) {
        const { modified, changes } = await this.#resolveDiceRoll(
          this.toObject().changes
        );

        if (modified) this.updateSource({ changes });
      }
    }
  }

  async _preUpdate(changed, options, user) {
    if (game.settings.get('demonlord', 'resolveFormulaeInActiveEffects')) {
    // Resolve dice roll formulae in changes
      if (this.parent instanceof Actor && changed.disabled === false) {
        const baseChanges = changed.changes ?? changed.system?.changes ?? this.toObject().changes;
        const { modified, changes } = await this.#resolveDiceRoll(baseChanges);

        if (modified) {
          if (changed.system) changed.system.changes = changes;
          else changed.changes = changes;
        }
      }
    }

    return super._preUpdate(changed, options, user);
  }

  async #resolveDiceRoll(changes) {
    const rollData = this.parent?.getRollData?.() ?? {};
    let modified = false;

    const resolved = await Promise.all(
      changes.map(async (change) => {
        if (typeof change.value !== "string" || !change.value.startsWith("@")) {
          return change;
        }

        const formula = change.value.slice(1).trim();
        // Only treat expressions containing dice terms as roll-once formulas
        if (!Roll.validate(formula)) {
          return change;
        }

        const roll = await new Roll(formula, rollData).evaluate();
        modified = true;
        return { ...change, value: String(roll.total) };
      })
    );

    return { modified, changes: resolved };
  }
}
