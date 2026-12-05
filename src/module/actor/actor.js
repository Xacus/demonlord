/* global _replace, _del */
/**
 * Extend the base Actor entity by defining a custom roll data structure which is ideal for the Simple system.
 * @extends {Actor}
 */
import {DLActiveEffects} from '../active-effects/item-effects'
import {DLAfflictions} from '../active-effects/afflictions'
import {capitalize, plusify} from '../utils/utils'
import launchRollDialog from '../dialog/roll-dialog'
import {
  postAttackToChat,
  postAttributeToChat,
  postItemToChat,
  postSpellToChat,
  postTalentToChat,
  postRestToChat,
  postCustomTextToChat
} from '../chat/roll-messages'
import {handleCreateAncestry, handleCreatePath, handleCreateRole, handleCreateTransformation, handleCreateRelic } from '../item/nested-objects'
import {TokenManager} from '../pixi/token-manager'
import {findAddEffect, findDeleteEffect} from "../demonlord"
import {collectBoonSources, applyBoonSelection} from '../rolls/boon-sources'
const tokenManager = new TokenManager()

export class DemonlordActor extends Actor {
  /* -------------------------------------------- */
  /*  Data preparation                            */

  /* -------------------------------------------- */

  /** @override */
  prepareData() {
    super.prepareData()
  }

  /* -------------------------------------------- */

  /**
   * Prepare actor data that doesn't depend on effects or derived from items
   * @override
   */
  prepareBaseData() {
    super.prepareBaseData()
    const system = this.system
    // Set the base perception equal to intellect
    if (this.type === 'character') {
      system.attributes.perception.value = system.attributes.intellect.value || 10
      system.characteristics.defense = 0  // assume defense = agility
      system.characteristics.health.max = 0
      system.characteristics.insanity.max = 0 // Set base insanity max
    } else if (this.type === 'creature' || this.type === 'vehicle') {
      // Set values to base
      for (const attribute of Object.values(system.attributes)) {
        attribute.value = attribute.base
      }

      system.characteristics.defense = system.characteristics.defenseBase
      system.characteristics.health.max = system.characteristics.health.maxBase
      system.characteristics.speed = system.characteristics.speedBase
      system.characteristics.size = system.characteristics.sizeBase
      this._source.system.characteristics.size = system.characteristics.sizeBase // Do source size to allow calculation in prepareDerivedData

      if (this.type === 'creature') {
        system.difficulty = system.difficultyBase
        system.characteristics.power = system.characteristics.powerBase
      }
    }

    foundry.utils.setProperty(system, 'bonuses', {
      attack: {
        boons: {
          strength: 0,
          agility: 0,
          intellect: 0,
          will: 0,
          perception: 0,
        },
        damage: '',
        plus20Damage: '',
        extraEffect: '',
      },
      challenge: {
        boons: {
          strength: 0,
          agility: 0,
          intellect: 0,
          will: 0,
          perception: 0,
        },
      },
      armor: {fixed: 0, agility: 0, defense: 0, override: 0},  // TODO: Remove override for v12
      defense: {
        boons: {
          spell: 0,
          weapon: 0,
          strength: 0,
          agility: 0,
          intellect: 0,
          will: 0,
          defense: 0,
          perception: 0,
        },
      },
    })

    foundry.utils.setProperty(system, 'maluses', {
      autoFail: {
        challenge: {
          strength: 0,
          agility: 0,
          intellect: 0,
          will: 0,
          perception: 0,
        },
        action: {
          strength: 0,
          agility: 0,
          intellect: 0,
          will: 0,
          perception: 0,
        },
      },
      halfSpeed: 0,  // TODO: Remove for v12
      noFastTurn: 0,
    })

    // Bound attribute value
    system.attributes.perception.max = 25
    for (const [key, attribute] of Object.entries(system.attributes)) {
      attribute.min = 0
      attribute.value = Math.min(attribute.max, Math.max(attribute.min, attribute.value))
      attribute.label = game.i18n.localize(`DL.Attribute${capitalize(key)}`)
      attribute.key = key
    }
    system.attributes.perception.label = game.i18n.localize(`DL.AttributePerception`)

    // Speed
    system.characteristics.speed = Math.max(0, system.characteristics.speed)
  }

  /* -------------------------------------------- */

  /**
   * Prepare actor data that depends on items and effects
   * @override
   */
  prepareDerivedData() {
    super.prepareDerivedData()
    const system = this.system

    // We can reapply some active effects if we know they happened
    // We're copying what it's done in applyActiveEffects
    const effectChanges = Array.from(this.allApplicableEffects()).reduce((changes, e) => {
      if (e.disabled || e.isSuppressed) return changes
      return changes.concat(e.changes.map(c => {
        c = foundry.utils.duplicate(c)
        c.effect = e
        c.priority = c.priority ?? (CONST.ACTIVE_EFFECT_CHANGE_TYPES[c.type] * 10)
        return c
      }))
    }, []).filter(e => e.key.startsWith("system.attributes") || e.key.startsWith("system.characteristics"))
    effectChanges.sort((a, b) => a.priority - b.priority)
    // effectChanges now contains active effects for attributes and characteristics sorted by priority


    // Clamp attribute values and calculate modifiers
    for (const attribute of Object.values(system.attributes)) {
      attribute.value = Math.min(attribute.max, Math.max(attribute.min, attribute.value))
      attribute.modifier = attribute.value - 10
    }

    // Maluses
    if (system.maluses.halfSpeed) system.characteristics.speed = Math.floor(system.characteristics.speed / 2)  // TODO: Remove for v12

    // --- Character specific data ---
    if (this.type === 'character') {
      if (!this.isTransformed) {
        // Override Perception value
        system.attributes.perception.value += system.attributes.intellect.modifier
        system.attributes.perception.value = Math.min(system.attributes.perception.max,
          Math.max(system.attributes.perception.min, system.attributes.perception.value),
        )
        system.attributes.perception.modifier = system.attributes.perception.value - 10
      }

      // Health and Healing Rate
      system.characteristics.health.max += system.attributes.strength.value

      // Armor
      system.characteristics.defense = (system.bonuses.armor.fixed || system.attributes.agility.value + system.bonuses.armor.agility) // + system.characteristics.defense // Applied as ActiveEffect further down
    }
    // --- Creature specific data ---
    else {
      //system.characteristics.defense = system.characteristics.defense || system.bonuses.armor.fixed || system.attributes.agility.value + system.bonuses.armor.agility
      if (system.characteristics.defense <= system.bonuses.armor.fixed) system.characteristics.defense = system.bonuses.armor.fixed
        else if (system.characteristics.defense <= system.attributes.agility.value + system.bonuses.armor.agility) system.characteristics.defense = system.attributes.agility.value + system.bonuses.armor.agility
    }

    // Insanity
    if (this.type !== 'vehicle') system.characteristics.insanity.max += system.attributes.will.value

    // --- Valid for all type of actors
    // Healing Rate
    system.characteristics.health.healingrate = system.characteristics.health.max / 4
    // Reapply healingrate from ActiveEffects
    for (let change of effectChanges.filter(e => e.key.includes("healingrate"))) {
      const result = ActiveEffect.applyChange(this, change)
      if (result !== null) this.overrides[change.key] = result
    }
    // And then round down
    system.characteristics.health.healingrate = Math.floor(system.characteristics.health.healingrate)
    // Insanity
    if (!system.characteristics.insanity) {
      system.characteristics.insanity = {
        min: 0,
        max: 0,
        value: 0,
        immune: 0
      }
    }

    // Final armor computation
    system.characteristics.defense += system.bonuses.armor.defense
    system.characteristics.defense = system.bonuses.armor.override || system.characteristics.defense // TODO: Remove for v12
    for (let change of effectChanges.filter(e => e.key.includes("defense") && (this.type === 'character' ? e.key.startsWith("system.characteristics") : false))) {
      const result = ActiveEffect.applyChange(this, change)
      if (result !== null) this.overrides[change.key] = result
    }

    // Adjust size here
    const originalSize = this._source.system.characteristics.size
    let modifiedSize = 0
    let newSize = originalSize
    modifiedSize = this.getSizeFromString(originalSize)

    for (let change of effectChanges.filter(e => e.key.includes("size"))) {
      let sizeMod = 0

      sizeMod = this.getSizeFromString(change.value)

      switch (change.type) {
        case 'custom':
          break
        case 'multiply':
          modifiedSize *= sizeMod
          break
        case 'add':
          modifiedSize += sizeMod
          break
        case 'subtract':
          modifiedSize -= sizeMod
          break
        case 'downgrade':
          modifiedSize = Math.min(modifiedSize, sizeMod)
          break
        case 'upgrade':
          modifiedSize = Math.max(modifiedSize, sizeMod)
          break
        case 'override':
          modifiedSize = sizeMod
          break
      }

      // Round to avoid inconsistent sizees
      if (modifiedSize > 1) {
        modifiedSize = Math.floor(modifiedSize)
      }

      newSize = this.getSizeFromNumber(modifiedSize)
    }

    this.system.characteristics.size = newSize

  }

  /**
   * Iterate over all applicable effects, but only for worn items
   * @override */
  *allApplicableEffects() {
    for (const effect of super.allApplicableEffects()) {
      if (effect.parent?.system?.wear === false) continue;
      yield effect;
    }
  }

  /* -------------------------------------------- */
  /*  _onOperations                                */

  /* -------------------------------------------- */

  /** @override */
  async toggleStatusEffect(statusId, options) {
    // Check we're not immune to this condition
    if (this.isImmuneToAffliction(statusId)) {
      ui.notifications.warn(game.i18n.localize('DL.DialogWarningActorImmune'));
      return false;
    } else {
      return await super.toggleStatusEffect(statusId, options)
    }
  }

  /** @override */
  async _onUpdate(changed, options, user) {
    await super._onUpdate(changed, options, user)
    if (user !== game.userId) return
    if (changed?.level != null || changed?.system?.level != null) {
      await this._handleDescendantDocuments(changed, {debugCaller: '_onUpdate'})
    }
    if (changed.system?.characteristics?.health) await this.handleHealthChange()
  }

  async _handleDescendantDocuments(changed, options = {}) {
    //TODO: Remove logs when stable
    console.log(`DEMONLORD | Calling _handleDescendantDocuments from ${options?.debugCaller || '??'}`)
    await DLActiveEffects.toggleEffectsByActorRequirements(this)
    await this.setUsesOnSpells()
    await this.setEncumbrance()
    return await Promise.resolve()
  }

  /* -------------------------------------------- */

  async _onCreateDescendantDocuments(documentParent, collection, documents, data, options, userId) {
    await super._onCreateDescendantDocuments(documentParent, collection, documents, data, options, userId)
    if (collection === 'items' && userId === game.userId)
      await this._handleOnCreateDescendant(documents).then(_ => this.sheet.render())
  }

  async _handleOnCreateDescendant(documents) {
    console.log('DEMONLORD | Calling _handleOnCreateDescendant', documents)
    for await (const doc of documents) {
      // Ancestry and path creations
      if (doc.type === 'ancestry') {
        await handleCreateAncestry(this, doc)
      } else if (doc.type === 'path') {
        await handleCreatePath(this, doc)
      } else if (doc.type === 'creaturerole') {
        await handleCreateRole(this, doc)
      } else if (doc.type === 'transformation') {
        await handleCreateTransformation(this, doc)
      } else if (doc.type === 'relic') {
        await handleCreateRelic(this, doc)
      }

      await DLActiveEffects.embedActiveEffects(this, doc, 'create')

      // Also, if any of the effects in the document contains an affliction, activate it
      if (['character', 'creature'].includes(this.type)) {
        const effects = doc.effects.filter(e => e.transfer && e.changes.some(c => c.key === 'system.maluses.affliction'))
        for (const activeEffect of effects) {
          const changes = activeEffect.changes
          for (const affliction of changes.filter(c => c.key === 'system.maluses.affliction')) {
            if (!this.isImmuneToAffliction(affliction.value.toLowerCase())) {
              await this.setFlag('demonlord', affliction.value.toLowerCase(), true)
              await findAddEffect(this, affliction.value.toLowerCase())
            }
          }
        }
      }
    }
    // No need to update if nothing was changed
    if (documents.length > 0) {
      await this._handleDescendantDocuments(documents[0].parent, {debugCaller: `_handleOnCreateDescendant [${documents.length}]`})
    }
    return await Promise.resolve()
  }

  /* -------------------------------------------- */

  async _onUpdateDescendantDocuments(documentParent, collection, documents, data, options, userId) {
    await super._onUpdateDescendantDocuments(documentParent, collection, documents, data, options, userId)

    // Check if only the flag has changed. If so, we can skip the handling
    const keys = new Set(data.reduce((prev, r) => prev.concat(Object.keys(r)), []))
    if (keys.size <= 2 && keys.has('flags')) {
      // Maybe check if the changed flag is 'levelRequired'?
      return
    } else if (keys.size <= 3 && keys.has('disabled')) {
      // Most likely a round advanced, ignore it
      return
    }

    // Don't need to update anything if the only change is the edit item state
    const isNameChange = documents.length === 1 && data[0].name !== undefined

    if ((collection === 'items' || collection === 'effects') && userId === game.userId && !options.noEmbedEffects)
      await this._handleOnUpdateDescendant(documents, isNameChange).then(_ => this.sheet.render())
  }

  async _handleOnUpdateDescendant(documents, isNameChange) {
    console.log('DEMONLORD | Calling _handleOnUpdateDescendant', documents)

    // Delete all effects created by this item and re-add them
    const effectsToDelete = []

    for await (const doc of documents) {
      effectsToDelete.push(...doc.parent.effects.filter(e => e.origin === doc.uuid).map(e => e.id))
      await DLActiveEffects.embedActiveEffects(this, doc, 'update')
    }

    if (isNameChange) {
      await this.deleteEmbeddedDocuments('ActiveEffect', effectsToDelete)
    }

    // No need to update if nothing was changed
    if (documents.length > 0) {
      await this._handleDescendantDocuments(documents[0].parent, {debugCaller: `_handleOnUpdateDescendant [${documents.length}]`})
    }
    return await Promise.resolve()
  }

  async _onDeleteDescendantDocuments(documentParent, collection, documents, ids, options, userId) {
    await super._onDeleteDescendantDocuments(documentParent, collection, documents, ids, options, userId)

    if (userId === game.userId) {
      await this._handleOnDeleteDescendantDocuments(documents)
    }
  }

  async _handleOnDeleteDescendantDocuments(documents) {

    // Also, if any of the effects in the deleted documents contains an affliction (and it's the last instance of this affliction), remove it
    if (['character', 'creature'].includes(this.type)) {
      for (const doc of documents.filter(d => d.effects?.some(e => e.changes?.some(c => c.key === 'system.maluses.affliction')))) {
        const effects = doc.effects.filter(e => e.transfer && e.changes?.some(c => c.key === 'system.maluses.affliction'))
        for (const activeEffect of effects) {
          const changes = activeEffect.changes
          for (const affliction of changes.filter(c => c.key === 'system.maluses.affliction')) {
            if (!this.appliedEffects?.some(e => e.changes.some(c => c.key === 'system.maluses.affliction'))) {
              await this.setFlag('demonlord', affliction.value.toLowerCase(), false)
              await findDeleteEffect(this, affliction.value.toLowerCase())
            }
          }
        }
      }
    }
  }

  /**
   * Get actor attribute by localized name
   * @param attributeName                    Localized name
   */
  getAttribute(attributeName) {
    if (!attributeName) return ""
    const attributes = {
      [game.i18n.localize("DL.AttributeStrength").toLowerCase()]: "strength",
      [game.i18n.localize("DL.AttributeAgility").toLowerCase()]: "agility",
      [game.i18n.localize("DL.AttributeIntellect").toLowerCase()]: "intellect",
      [game.i18n.localize("DL.AttributeWill").toLowerCase()]: "will",
      [game.i18n.localize("DL.AttributePerception").toLowerCase()]: "perception",
    }
    const normalizedName = attributes[attributeName.toLowerCase()] || attributeName.toLowerCase()
    return foundry.utils.getProperty(this.system, `attributes.${normalizedName}`, this.system[attributeName])
  }

  /* -------------------------------------------- */
  /*  Rolls and Actions                           */

  /* -------------------------------------------- */
  rollFormula(mods, boba, bobaRerolls) {
    let rollFormula = '1d20'
    for (const mod of mods) {
      rollFormula += plusify(mod)
    }
    if (boba > 0 && parseInt(bobaRerolls) > 0) rollFormula += `+${boba}d6r1kh`
    else if (boba) rollFormula += plusify(boba) + 'd6kh'

    if (boba !== 0 && game.settings.get('demonlord', 'optionalRuleDieRollsMode') === 's') {
      let staticBoonsAndBanes = 2 + Math.abs(boba)
      if (staticBoonsAndBanes > 5) staticBoonsAndBanes = 5
      rollFormula = '1d20'
      if (boba > 0) {
        rollFormula += plusify(staticBoonsAndBanes)
      } else {
        rollFormula += `-${staticBoonsAndBanes}`
      }
      for (const mod of mods) {
        rollFormula += plusify(mod)
      }
    }

    if (game.settings.get('demonlord', 'optionalRuleDieRollsMode') === 'b') {
      rollFormula = rollFormula.replace('d6r1kh', 'd3r1kh')
      rollFormula = rollFormula.replace('d6kh', 'd3kh')
      rollFormula = rollFormula.replace('1d20', '3d6')
    }

    console.log(rollFormula)
    return rollFormula
  }

  parseRollFormula(target) {
  	let result = null
  	let rollFormula = target.system.horrifyingInsanityFormula

  	if (Roll.validate(rollFormula)) result = rollFormula
    if (!result && rollFormula)  console.warn(game.i18n.format("DL.DialogInvalidRollFormula", {rollFormula : rollFormula}))

  	return result
  }

  isFearRollCompleted(target) {
  	let actor = this
  	const immuneArray = actor.appliedEffects.filter(x => x.name === game.i18n.format('DL.FearRollAgainst', {
  		creature: target.name
  	}))
  	let result = false
  	for (const e of immuneArray) {
  		if (foundry.utils.getProperty(e, 'flags.demonlord.immuneToActoruuid') === target.uuid) result = true
  	}
  	return result
  }

  isFrightenedFrom(target) {
  	let actor = this
    if (this.type === 'creature')
    {
      if (target.system.frightening && target.system.horrifying && this.system.frightening && this.system.horrifying) return false
      if (target.system.frightening && this.system.frightening) return false
      if (target.system.horrifying && this.system.horrifying) return false
      if (target.system.frightening && target.system.horrifying && (!this.system.frightening || !this.system.horrifying)) return true
      if (target.system.frightening && !this.system.frightening) return true
      if (target.system.horrifying && !this.system.horrifying) return true
    }
  	const immuneArray = actor.appliedEffects.filter(x => x.name === game.i18n.format('DL.FrightenedBy', {
  		creature: target?.name
  	}))
  	let result = false
  	for (const e of immuneArray) {
  		if (foundry.utils.getProperty(e, 'flags.demonlord.FrightenedFromActoruuid') === target.uuid) result = true
  	}
  	return result
  }

getTargetAttackBane(target) {
  const attacker = this
  if (!target) return 0
  if (!game.settings.get('demonlord', 'horrifyingBane') || attacker.isImmuneToAffliction('frightened')) return 0
  const ignoreLevelDependentBane =
    game.settings.get('demonlord', 'optionalRuleLevelDependentBane') &&
    ((attacker.system?.level >= 3 && attacker.system?.level <= 6 && target?.system?.difficulty <= 25) ||
      (attacker.system?.level >= 7 && target?.system?.difficulty <= 50)) ? false : true
  let baneValue = game.settings.get('demonlord', 'optionalRuleTraitMode2025')
    ? (ignoreLevelDependentBane && !attacker.system.horrifying && !attacker.system.frightening && (target?.system.frightening || target?.system.horrifying) && 1) || 0
    : (ignoreLevelDependentBane && !attacker.system.horrifying && !attacker.system.frightening && target?.system.horrifying && 1) || 0

  // Adjust bane if source of affliction can be seen, actor already has 1 (frightened), we need to add the difference
  // 0 - no bane
  // 1 - creature is horrifying, creature is frightening (only 2025 trtait mode)
  // 2 - creature firhtened
  if (attacker.isFrightenedFrom(target)) baneValue += 2
  return baneValue
}

async expireEffectsWithSpecialDurations(specialDurations) {
  await this.deleteEmbeddedDocuments('ActiveEffect', this.effects.filter(e => specialDurations.includes(e.duration.expiry)).map(e => e.id))
}

  /**
   * Rolls an attack using an Item
   * @param item                    Weapon / Spell / Talent used for attacking
   * @param inputBoons              Number of boons/banes from the user dialog
   * @param inputModifier           Attack modifier from the user dialog
   */
  async rollItemAttack(item, inputBoons = 0, inputModifier = 0, token = null, selection) {
    const attacker = this
    const defender = token ? token.actor : null
    let defenderToken = []
    const itemMacroEnabled = game.settings.get('demonlord', 'enableItemMacro')
    if (token) defenderToken.push(token)

    // Get attacker attribute and defender attribute name
    let attackAttribute = item.system.action?.attack?.toLowerCase()
    const defenseAttribute = item.system.action?.against?.toLowerCase()
    if (itemMacroEnabled) await item.executeDLMacro({},{pass : 'preRollAttack', attackAttribute : attackAttribute, defenseAttribute: defenseAttribute, targetActorUuid: defender?.uuid})

    if (game.settings.get('demonlord', 'finesseAutoSelect') && attackAttribute === '' && item.system.properties?.toLowerCase().includes('finesse')) {
        if (this.system.attributes.strength.value > this.system.attributes.agility.value) attackAttribute = 'strength'
        else attackAttribute = 'agility'
    }

    // If no attack mod selected, warn user
    // Actually, there's a valid reason to not set the attack mod, especially for vehicles
    /*if (!attackAttribute) {
      ui.notifications.error(game.i18n.localize('DL.DialogWarningWeaponAttackModifier'))
      return
    }*/
    // if !target -> ui.notifications.warn(Please select target) ??

    // Attack modifier and Boons/Banes
    const modifiers = [
      parseInt(item.system.action?.rollbonus) || 0,
      parseInt(attacker.system?.attributes[attackAttribute]?.modifier) || 0,
      parseInt(attacker.system?.bonuses.attack.modifier?.[attackAttribute]) || 0,
      parseInt(attacker.system?.bonuses.attack.modifier?.all) || 0,
      parseInt(attacker.system?.bonuses.attack.modifier?.weapon) || 0,
      parseInt(inputModifier) || 0,
    ]

    let boons =
      (parseInt(item.system.action.boonsbanes) || 0) +
      (parseInt(inputBoons) || 0) +
      (parseInt(attacker.system.bonuses.attack.boons[attackAttribute]) || 0) +
      (parseInt(attacker.system.bonuses.attack.boons.all) || 0) +
      (parseInt(attacker.system.bonuses.attack.boons.weapon) || 0)

      boons -=
        (parseInt(defender?.system.bonuses.defense.boons[defenseAttribute]) || 0) +
        (parseInt(defender?.system.bonuses.defense.boons.all) || 0) +
        (parseInt(defender?.system.bonuses.defense.boons.weapon) || 0) + this.getTargetAttackBane(defender)

    // Check if requirements met
    if (item.system.wear && parseInt(item.system.requirement?.minvalue) > attacker.getAttribute(item.system.requirement?.attribute)?.value)
      boons--
    const boonsReroll = parseInt(this.system.bonuses.rerollBoon1Dice)

    // Roll the attack
    const resolvedBoons = applyBoonSelection(collectBoonSources(this, {attribute: attackAttribute, defense: defenseAttribute, item, target: defender, category: 'weapon'}), boons, inputBoons, selection)
    boons = resolvedBoons.total
    const attackRoll = new Roll(this.rollFormula(modifiers, boons, boonsReroll), attacker.system)
    attackRoll.options.boonSources = resolvedBoons.sources
    await attackRoll.evaluate()

    postAttackToChat(attacker, defender, item, attackRoll, attackAttribute, defenseAttribute, parseInt(inputBoons) || 0, parseInt(inputModifier) || 0)

    const targetNumber =
      defenseAttribute === 'defense'
        ? defender?.system.characteristics.defense
        : defender?.system.attributes[defenseAttribute]?.value || ''

    const hitTarget = (defender && attackRoll?.total >= targetNumber) ? defenderToken : []

    await this.expireEffectsWithSpecialDurations(['nextD20Roll', 'nextAttackRoll']) 

    Hooks.call('DL.RollAttack', {
      sourceToken: attacker.token || tokenManager.getTokenByActorId(attacker.id),
      targets: defenderToken,
      itemId: item.id,
      hitTargets: hitTarget,
      attackRoll: attackRoll
    })

    if (itemMacroEnabled) {
      const successfullHit = (defender && attackRoll?.total >= targetNumber) ? true : false
      const plus20 = attackRoll?.total >= 20 && (targetNumber ? attackRoll?.total > targetNumber + (game.settings.get('demonlord', 'optionalRuleExceedsByFive') ? 5 : 4) : true)
      await item.executeDLMacro({},{pass : 'postRollAttack', attackRoll : attackRoll, targetNumber: targetNumber, successfullHit: successfullHit, plus20: plus20, targetActorUuid: defender?.uuid})
    }
  }

  /**
   * Roll an attack using a weapon, calling a dialog for the user to input boons and modifiers
   * @param itemID          The id of the item
   * @param _options         Additional options
   */
  async rollWeaponAttack(itemID, _options = {event: null}) {
    const targets = tokenManager.targets
    const item = this.getEmbeddedDocument('Item', itemID)
    let ammoItem

    // Check if there is an ammo for weapon
    if (item.system.consume.ammorequired) {
      ammoItem = await this.items.find(x => x.id === item.system.consume.ammoitemid)
      if (ammoItem) {
        if (ammoItem.system.quantity === 0) {
          return ui.notifications.warn(
            game.i18n.format('DL.WeaponRunOutOfAmmo', {
              weaponName: item.name,
            }),
          )
        }
      } else {
        return ui.notifications.warn(
          game.i18n.format('DL.WeaponNoAmmo', {
            weaponName: item.name,
          }),
        )
      }
    }

    // If no attribute to roll, roll without modifiers and boons
    const attribute = item.system.action?.attack
    /*if (!attribute) {
      this.rollItemAttack(item, 0, 0)
      return
    }*/

    // Check if actor is blocked by an affliction
    if (!DLAfflictions.isActorBlocked(this, 'action', attribute))
      launchRollDialog(this, game.i18n.localize('DL.DialogAttackRoll') + game.i18n.localize(item.name), async (event, html, selection) => {
        for (const target of targets) {
          await this.rollItemAttack(item, html.form.elements.boonsbanes.value, html.form.elements.modifier.value, target, selection)
        }
        if (targets.length === 0 ) this.rollItemAttack(item, html.form.elements.boonsbanes.value, html.form.elements.modifier.value, null, selection)
        // Decrease ammo quantity
        if (item.system.consume.ammorequired) {
          await ammoItem.update({
            'system.quantity': ammoItem.system.quantity - item.system.consume.amount,
          })
        }
      }, false, {item, category: 'weapon', targets})
  }
  /* -------------------------------------------- */

  async rollAttributeChallenge(attribute, inputBoons, inputModifier, options, selection) {
    const modifiers = [parseInt(inputModifier), this.getAttribute(attribute.key)?.modifier || 0]
    let boons = (parseInt(inputBoons) || 0) + (parseInt(this.system.bonuses.challenge.boons[attribute.key]) || 0) + (parseInt(this.system.bonuses.challenge.boons.all) || 0)
    const boonsReroll = parseInt(this.system.bonuses.rerollBoon1Dice)

    const resolvedBoons = applyBoonSelection(collectBoonSources(this, {kind: 'challenge', attribute: attribute.key}), boons, inputBoons, selection)
    boons = resolvedBoons.total
    const challengeRoll = new Roll(this.rollFormula(modifiers, boons, boonsReroll), this.system)
    challengeRoll.options.boonSources = resolvedBoons.sources
    await challengeRoll.evaluate()

    if (options) postCustomTextToChat(this, challengeRoll, options, attribute.key)
    else
        postAttributeToChat(this, attribute.key, challengeRoll, parseInt(inputBoons) || 0, parseInt(inputModifier) || 0)

    await this.expireEffectsWithSpecialDurations(['nextD20Roll', 'nextChallengeRoll']) 

    return challengeRoll
  }

  rollChallenge(attribute) {
    if (typeof attribute === 'string' || attribute instanceof String) attribute = this.getAttribute(attribute)

    if (!DLAfflictions.isActorBlocked(this, 'challenge', attribute.key))
      launchRollDialog(this, this.name + ' - ' + game.i18n.localize('DL.DialogChallengeRoll') + attribute.label, async (event, html, selection) =>
        await this.rollAttributeChallenge(attribute, html.form.elements.boonsbanes.value, html.form.elements.modifier.value, undefined, selection),
      false, {kind: 'challenge', attribute: attribute.key})
  }

  /* -------------------------------------------- */

  async rollAttributeAttack(attribute, defense, inputBoons, inputModifier, selection) {

    const attacker = this
    const defendersTokens = tokenManager.targets
    const defender = defendersTokens[0]?.actor
    const modifiers = [
      parseInt(inputModifier),
      parseInt(attacker.system?.attributes[attribute.key]?.modifier) || 0,
      parseInt(attacker.system?.bonuses?.attack?.modifier?.[attribute.key]) || 0,
      parseInt(attacker.system?.bonuses?.attack?.modifier?.all) || 0,
    ]

    let boons =
      (parseInt(inputBoons) || 0) +
      (parseInt(attacker.system.bonuses.attack.boons?.[attribute.key]) || 0) +
      (parseInt(attacker.system.bonuses.attack.boons?.all) || 0)

    if (defendersTokens.length === 1) boons -= (defender?.system.bonuses.defense.boons[defense] || 0) + (defender?.system.bonuses.defense.boons.all || 0) +
       this.getTargetAttackBane(defender)

    const boonsReroll = parseInt(this.system.bonuses.rerollBoon1Dice)

    // We're sending this to postAttackToChat. Fix at some point
    const fakeItem = {
      name: game.i18n.localize('DL.AttributeAttack'),
      img: this.img,
      type: 'attribute',
      system: {
        action: { }
      }
    }

    const resolvedBoons = applyBoonSelection(collectBoonSources(this, {attribute: attribute.key, defense, target: defendersTokens.length === 1 ? defender : null}), boons, inputBoons, selection)
    boons = resolvedBoons.total
    const attackRoll = new Roll(this.rollFormula(modifiers, boons, boonsReroll), this.system)
    attackRoll.options.boonSources = resolvedBoons.sources
    await attackRoll.evaluate()
    postAttackToChat(this, tokenManager.targets[0]?.actor, fakeItem, attackRoll, attribute.key, defense, parseInt(inputBoons) || 0, parseInt(inputModifier) || 0)

    await this.expireEffectsWithSpecialDurations(['nextD20Roll', 'nextChallengeRoll']) 

    return attackRoll
  }

  rollAttack(attribute) {
    if (typeof attribute === 'string' || attribute instanceof String) attribute = this.getAttribute(attribute)

    if (!DLAfflictions.isActorBlocked(this, 'attack', attribute.key))
      launchRollDialog(this, this.name + ' - ' + game.i18n.localize('DL.DialogAttackRoll') + attribute.label, async (event, html, selection) =>
        await this.rollAttributeAttack(attribute, html.form.elements.defense.value, html.form.elements.boonsbanes.value, html.form.elements.modifier.value, selection),
      true, {attribute: attribute.key, targets: tokenManager.targets, singleTarget: true}
    )
  }

  /* -------------------------------------------- */

  async rollTalent(itemID, _options = {event: null}) {
    const item = this.items.get(itemID)

    if (_options.event?.shiftKey) {
      postTalentToChat(this, item, null, null, null)
    } else {
      if (DLAfflictions.isActorBlocked(this, 'challenge', 'strength'))
        //FIXME
        return

      const uses = parseInt(item.system?.uses?.value) || 0
      const usesMax = parseInt(item.system?.uses?.max) || 0

      if (usesMax !== 0 && uses >= usesMax) {
        ui.notifications.warn(game.i18n.localize('DL.TalentMaxUsesReached'))
        return
      }

      if (item.system?.action?.attack) {
        launchRollDialog(this, game.i18n.localize('DL.TalentVSRoll') + game.i18n.localize(item.name), async (event, html, selection) =>
          await this.useTalent(item, html.form.elements.boonsbanes.value, html.form.elements.modifier.value, selection),
        false, {item, targets: tokenManager.targets, singleTarget: true})
      } else {
        await this.useTalent(item, 0, 0)
      }
    }
  }

  async useTalent(talent, inputBoons, inputModifier, selection) {
    const talentData = talent.system
    const targets = tokenManager.targets
    const target = targets[0]
    const itemMacroEnabled = game.settings.get('demonlord', 'enableItemMacro')
    let attackRoll = null

    if (!talentData?.action?.attack) {
      if (itemMacroEnabled) await talent.executeDLMacro({},{pass : 'preRollTalent', targetActorUuid: target?.actor.uuid})
      await this.activateTalent(talent, true)
      if (itemMacroEnabled) await talent.executeDLMacro({},{pass : 'postRollTalent', targetActorUuid: target?.actor.uuid})
    } else {
      await this.activateTalent(talent, Boolean(talentData.action?.damageActive))

      const attackAttribute = talentData.action.attack.toLowerCase()
      const defenseAttribute = talentData.action?.against?.toLowerCase()
      const attacker = this

      const modifiers = [
        parseInt(talentData.action?.rollbonus) || 0,
        parseInt(attacker.system?.attributes[attackAttribute]?.modifier) || 0,
        parseInt(attacker.system?.bonuses.attack.modifier?.[attackAttribute]) || 0,
        parseInt(attacker.system?.bonuses.attack.modifier?.all) || 0,
        parseInt(inputModifier) || 0,
      ]

      let boons =
        (parseInt(inputBoons) || 0) +
        (parseInt(this.system.bonuses.attack.boons[attackAttribute]) || 0) +
        (parseInt(this.system.bonuses.attack.boons.all) || 0) +
        parseInt(talentData.action?.boonsbanes || 0)

      if (targets.length === 1)
        boons -= (
          (target?.actor?.system.bonuses.defense.boons[defenseAttribute] || 0) +
          (target?.actor?.system.bonuses.defense.boons.all || 0) +
          this.getTargetAttackBane(target.actor))

      const boonsReroll = parseInt(this.system.bonuses.rerollBoon1Dice)
      if (itemMacroEnabled) await talent.executeDLMacro({},{pass : 'preRollTalent', attackAttribute: attackAttribute, defenseAttribute: defenseAttribute, targetActorUuid: target?.actor.uuid})
      const resolvedBoons = applyBoonSelection(collectBoonSources(this, {attribute: attackAttribute, defense: defenseAttribute, item: talent, target: targets.length === 1 ? target?.actor : null}), boons, inputBoons, selection)
      boons = resolvedBoons.total
      attackRoll = new Roll(this.rollFormula(modifiers, boons, boonsReroll), this.system)
      attackRoll.options.boonSources = resolvedBoons.sources
      await attackRoll.evaluate()

      await this.expireEffectsWithSpecialDurations(['nextD20Roll', 'nextAttackRoll']) 

      if (itemMacroEnabled) {
        let successfullHit = false
        let targetNumber
        if (targets.length) {
          const defender = target.actor
          targetNumber =
            defenseAttribute === 'defense'
              ? defender?.system.characteristics.defense
              : defender?.system.attributes[defenseAttribute]?.value || ''
          successfullHit = defender && attackRoll?.total >= targetNumber ? true : false
        }
        const plus20 =
          attackRoll?.total >= 20 &&
          (targetNumber
            ? attackRoll?.total > targetNumber + (game.settings.get('demonlord', 'optionalRuleExceedsByFive') ? 5 : 4)
            : true)

          await talent.executeDLMacro({},{pass : 'postRollTalent', attackRoll: attackRoll, targetNumber: targetNumber,  successfullHit: successfullHit, plus20: plus20, targetActorUuid: target?.actor.uuid})
        }
    }

    Hooks.call('DL.UseTalent', {
      sourceToken: this.token || tokenManager.getTokenByActorId(this.id),
      targets: targets,
      itemId: talent.id,
      attackRoll: attackRoll
    })

    postTalentToChat(this, talent, attackRoll, target?.actor, parseInt(inputBoons) || 0, parseInt(inputModifier) || 0)
    return attackRoll
  }

  /* -------------------------------------------- */

  async rollSpell(itemID, _options = {event: null}) {
    const item = this.items.get(itemID)

    if (_options.event?.shiftKey) {
      postSpellToChat(this, item, null, null, null, null)
    } else {
      const targets = tokenManager.targets
      const isAttack = item.system.spelltype === 'Attack'
      const attackAttribute = item.system?.action?.attack?.toLowerCase()
      const challengeAttribute = item.system?.attribute?.toLowerCase()

      // Check if actor is blocked
      // If it has an attack attribute, check action attack else if it has a challenge attribute, check action challenge
      if (isAttack && attackAttribute && DLAfflictions.isActorBlocked(this, 'attack', attackAttribute)) return
      else if (challengeAttribute && DLAfflictions.isActorBlocked(this, 'challenge', challengeAttribute)) return

      // Check uses
      const uses = parseInt(item.system?.castings?.value) || 0
      const usesMax = parseInt(item.system?.castings?.max) || 0

      if (usesMax !== 0 && uses >= usesMax) {
        ui.notifications.warn(game.i18n.localize('DL.SpellMaxUsesReached'))
        return
      } else await item.update({'system.castings.value': uses + 1}, {parent: this})

      if (isAttack && attackAttribute) {
        launchRollDialog(this, game.i18n.localize('DL.DialogSpellRoll') + game.i18n.localize(item.name), async (event, html, selection) => {
          for (const target of targets) {
            await this.useSpell(item, html.form.elements.boonsbanes.value, html.form.elements.modifier.value, [target], selection)
          }
          if (targets.length === 0 )  await this.useSpell(item,html.form.elements.boonsbanes.value, html.form.elements.modifier.value, [], selection)
        }, false, {item, category: 'spell', targets})
      } else {
        await this.useSpell(item, 0, 0)
      }
    }
  }

  async useSpell(spell, inputBoons, inputModifier, target = [], selection) {
    const spellData = spell.system
    const attackAttribute = spellData?.action?.attack?.toLowerCase()
    const defenseAttribute = spellData?.action?.against?.toLowerCase()
    const itemMacroEnabled = game.settings.get('demonlord', 'enableItemMacro')

    let attackRoll
    const targetActorUuid = (target.length) ? target[0].actor.uuid : null
    if (itemMacroEnabled) await spell.executeDLMacro({},{pass : 'preRollSpell', attackAttribute: attackAttribute, defenseAttribute: defenseAttribute, targetActorUuid: targetActorUuid})
    if (attackAttribute) {
      const attacker = this

      const modifiers = [
        parseInt(spellData.action?.rollbonus) || 0,
        parseInt(attacker.system?.attributes[attackAttribute]?.modifier) || 0,
        parseInt(attacker.system?.bonuses.attack.modifier?.[attackAttribute]) || 0,
        parseInt(attacker.system?.bonuses.attack.modifier?.all) || 0,
        parseInt(attacker.system?.bonuses.attack.modifier?.spell) || 0,
        parseInt(inputModifier) || 0,
      ]

      let boons =
        (parseInt(inputBoons) || 0) +
        (parseInt(spellData.action?.boonsbanes) || 0) +
        (parseInt(this.system.bonuses.attack.boons[attackAttribute]) || 0) +
        (parseInt(this.system.bonuses.attack.boons.all) || 0) +
        (parseInt(this.system.bonuses.attack.boons.spell) || 0)

      if (target)
        boons -=
          (parseInt(target[0]?.actor?.system.bonuses.defense.boons[defenseAttribute]) || 0) +
          (parseInt(target[0]?.actor?.system.bonuses.defense.boons.all) || 0) +
          (parseInt(target[0]?.actor?.system.bonuses.defense.boons.spell) || 0) +
          this.getTargetAttackBane(target[0]?.actor)

      const boonsReroll = parseInt(this.system.bonuses.rerollBoon1Dice)

      const resolvedBoons = applyBoonSelection(collectBoonSources(this, {attribute: attackAttribute, defense: defenseAttribute, item: spell, target: target[0]?.actor, category: 'spell'}), boons, inputBoons, selection)
      boons = resolvedBoons.total
      attackRoll = new Roll(this.rollFormula(modifiers, boons, boonsReroll), this.system)
      attackRoll.options.boonSources = resolvedBoons.sources
      await attackRoll.evaluate()
    }

    Hooks.call('DL.UseSpell', {
      sourceToken: this.token || tokenManager.getTokenByActorId(this.id),
      targets: target,
      itemId: spell.id,
      attackRoll: attackRoll
    })

    postSpellToChat(this, spell, attackRoll, target[0]?.actor, parseInt(inputBoons) || 0, parseInt(inputModifier) || 0)

    await this.expireEffectsWithSpecialDurations(['nextD20Roll', 'nextAttackRoll']) 

    // Add concentration if it's in the spell duration
    const concentrate = foundry.utils.deepClone(CONFIG.statusEffects['concentrate'])
    if (
      spell.system.duration.toLowerCase().includes('concentration') &&
      this.effects.find(e => e.statuses?.has('concentrate')) === undefined &&
      game.settings.get("demonlord", "concentrationEffect")
    ) {
      let result = spell.system.duration.match(/\d+/)
      if (result) {
        if (spell.system.duration.toLowerCase().includes('minute')) {
          concentrate.duration.value = result[0]
          concentrate.duration.units = 'minutes'
        } // hour
        else {
          concentrate.duration.value = result[0] * 60
          concentrate.duration.units = 'minutes'
        }
        concentrate.duration.expiry = null
      }
      concentrate.statuses = new Set([concentrate.id])
      ActiveEffect.create(concentrate, {parent: this})
    }

    if (itemMacroEnabled) {
      let successfullHit = false
      let targetNumber
      if (target.length) {
        const defender = target[0].actor
        targetNumber =
          defenseAttribute === 'defense'
            ? defender?.system.characteristics.defense
            : defender?.system.attributes[defenseAttribute]?.value || ''
        successfullHit = defender && attackRoll?.total >= targetNumber ? true : false
      }
      const plus20 =
        attackRoll?.total >= 20 &&
        (targetNumber
          ? attackRoll?.total > targetNumber + (game.settings.get('demonlord', 'optionalRuleExceedsByFive') ? 5 : 4)
          : true)
      await spell.executeDLMacro( {}, { pass: 'postRollSpell', attackRoll: attackRoll, successfullHit: successfullHit, plus20: plus20, targetActorUuid: targetActorUuid, }, )
    }

    return attackRoll
  }

  /* -------------------------------------------- */

  async rollItem(itemID, _options = {event: null}) {
    const item = this.items.get(itemID)

    if (_options.event?.shiftKey) {
      postItemToChat(this, item, null, null, null)
    } else {

      let deleteItem = false

      if (item.system.quantity != null && item.system.consumabletype) {
        if (item.system.quantity === 1 && item.system.autoDestroy) {
          deleteItem = true
        }

        if (item.system.quantity < 1 ) {
          if (item.system.autoDestroy) {
            return await item.delete()
          } else {
            return ui.notifications.warn(game.i18n.localize('DL.ItemMaxUsesReached'))
          }
        }

        await item.update({'system.quantity': --item.system.quantity}, {parent: this})
      }

      // Incantations
      if (item.system.consumabletype === 'I' && item.system.contents.length === 1) {
        item.system.contents[0].name = `${game.i18n.localize('DL.ConsumableTypeI')}: ${item.system.contents[0].name}`
        let spell = new Item(item.system.contents[0])
        let tempSpell = await this.createEmbeddedDocuments('Item', [spell])
        // Before deleting the spell we store the uuid of the spell in the chat card for later use
        const updateData = {[`flags.${game.system.id}.incantationSpellUuid`]: item.system.contents[0]._stats.compendiumSource};
        await tempSpell[0].update(updateData);
        await this.rollSpell(tempSpell[0].id)
        await this.deleteEmbeddedDocuments('Item', [tempSpell[0].id])
      } else {
        if (item.system?.action?.attack) {
          launchRollDialog(this, game.i18n.localize('DL.ItemVSRoll') + game.i18n.localize(item.name), async (event, html, selection) =>
        await this.useItem(item, html.form.elements.boonsbanes.value, html.form.elements.modifier.value, selection), false, {item, targets: tokenManager.targets, singleTarget: true})
        } else {
          await this.useItem(item, 0, 0)
        }
      }
      if (deleteItem) await item.delete()
    }

  }

  async useItem(item, inputBoons, inputModifier, selection) {
    const itemData = item.system
    const targets = tokenManager.targets
    const target = targets[0]
    let attackRoll = null
    const itemMacroEnabled = game.settings.get('demonlord', 'enableItemMacro')

    if (!itemData?.action?.attack) {
      if (itemMacroEnabled) await item.executeDLMacro({},{pass : 'preRollItem', targetActorUuid: target?.actor.uuid})
      postItemToChat(this, item, null, null, null)
      if (itemMacroEnabled) await item.executeDLMacro({},{pass : 'postRollItem', targetActorUuid: target?.actor.uuid})
      return
    } else {
      const attackAttribute = itemData.action.attack.toLowerCase()
      const defenseAttribute = itemData.action?.against?.toLowerCase()
      const attacker = this

      const modifiers = [
        parseInt(item.system.action.rollbonus) || 0,
        parseInt(attacker.system?.attributes[attackAttribute]?.modifier) || 0,
        parseInt(attacker.system?.bonuses.attack.modifier?.[attackAttribute]) || 0,
        parseInt(attacker.system?.bonuses.attack.modifier?.all) || 0,
        parseInt(inputModifier) || 0,
      ]

      let boons =
        (parseInt(inputBoons) || 0) +
        (parseInt(this.system.bonuses.attack.boons[attackAttribute]) || 0) +
        (parseInt(this.system.bonuses.attack.boons.all) || 0) +
        parseInt(itemData.action?.boonsbanes || 0)

      if (targets.length === 1)
        boons -= (
          (parseInt(target?.actor?.system.bonuses.defense.boons[defenseAttribute]) || 0) +
          (parseInt(target?.actor?.system.bonuses.defense.boons.all || 0)) +
          this.getTargetAttackBane(target.actor))

      const boonsReroll = parseInt(this.system.bonuses.rerollBoon1Dice)

      if (itemMacroEnabled) await item.executeDLMacro({},{pass : 'preRollItem', attackAttribute : attackAttribute, defenseAttribute: defenseAttribute, targetActorUuid: target?.actor.uuid})
      const resolvedBoons = applyBoonSelection(collectBoonSources(this, {attribute: attackAttribute, defense: defenseAttribute, item, target: targets.length === 1 ? target?.actor : null}), boons, inputBoons, selection)
      boons = resolvedBoons.total
      attackRoll = new Roll(this.rollFormula(modifiers, boons, boonsReroll), this.system)
      attackRoll.options.boonSources = resolvedBoons.sources
      await attackRoll.evaluate()

    await this.expireEffectsWithSpecialDurations(['nextD20Roll', 'nextAttackRoll']) 

    if (itemMacroEnabled) {
      const defender = target?.actor
      const targetNumber =
          defenseAttribute === 'defense'
            ? defender?.system.characteristics.defense
            : defender?.system.attributes[defenseAttribute]?.value || ''
      const successfullHit = (target && attackRoll?.total >= targetNumber) ? true : false
      const plus20 = attackRoll?.total >= 20 && (targetNumber ? attackRoll?.total > targetNumber + (game.settings.get('demonlord', 'optionalRuleExceedsByFive') ? 5 : 4) : true)
      await item.executeDLMacro({},{pass : 'preRollItem', attackRoll : attackRoll, targetNumber: targetNumber, successfullHit: successfullHit, plus20: plus20, targetActorUuid: target?.actor.uuid})
    }
    }
    postItemToChat(this, item, attackRoll, target?.actor, parseInt(inputBoons) || 0)
    return attackRoll
  }

  /* -------------------------------------------- */

  async rollCorruption() {
    const corruptionRoll = new Roll('1d20')
    await corruptionRoll.evaluate()
    postCustomTextToChat(this, corruptionRoll, { mode: 'corruptionRoll' })
  }

  /* -------------------------------------------- */

  async goingMad() {
    let actor = this
    const compendia = await game.packs.get('sdlc-1000.tables')
    if (compendia) {
      const compendiumRollTables = await compendia.getDocuments()
      const tableMadness = compendiumRollTables.find(i => i.name === 'Madness')
      if (tableMadness) await tableMadness.draw()
    }
    const frightenedEffect = actor.effects.find(e => e.statuses?.has('frightened'))
    await frightenedEffect?.delete()
  }

  async setInsanityValue(increment) {
    let actor = this

    // Nested function
    async function stunnedChallengeRoll() {
      if (!actor.isImmuneToAffliction('stunned')) {
        const attribute = actor.getAttribute('will')
        let roll = await actor.rollAttributeChallenge(attribute, 0, 0, {mode: 'stunnedRoll'})
        const targetNumber = game.settings.get('demonlord', 'optionalRuleDieRollsMode') === 'b' ? 11 : 10
        if (roll.total < targetNumber) {
          const stunnedEffect = foundry.utils.deepClone(CONFIG.statusEffects['stunned'])
          stunnedEffect.statuses = new Set([stunnedEffect.id])
          stunnedEffect.duration.units = 'rounds'
          stunnedEffect.duration.value = 1
          stunnedEffect.duration.expiry = null
          await ActiveEffect.create(stunnedEffect, {
            parent: actor,
          })
        }
      } else ui.notifications.warn(game.i18n.localize('DL.DialogWarningActorImmuneStunned'))
    }

    let newValue =
      actor.system.characteristics.insanity.value + increment < actor.system.characteristics.insanity.max
        ? actor.system.characteristics.insanity.value + increment
        : actor.system.characteristics.insanity.max
    const isFrightened = actor.effects.find(e => e.statuses?.has('frightened')) === undefined ? false : true
    const isStunned = actor.effects.find(e => e.statuses?.has('stunned')) === undefined ? false : true
    await actor.update({ 'system.characteristics.insanity.value': newValue })
    if (!isFrightened) {
      const frightenedEffect = foundry.utils.deepClone(CONFIG.statusEffects['frightened'])
      frightenedEffect.statuses = new Set([frightenedEffect.id])
      frightenedEffect.duration.units = 'rounds'
      frightenedEffect.duration.value = newValue
      frightenedEffect.duration.expiry = null

      if (!actor.isImmuneToAffliction('frightened')) {
        await ActiveEffect.create(frightenedEffect, {
          parent: actor,
        })
      } else ui.notifications.warn(game.i18n.localize('DL.DialogWarningActorImmuneFrightened'))
    } else {
      const frightenedEffect = actor.effects.find(e => e.statuses?.has('frightened'))
      // Only update effect duration if lasts longer than the current one
      if ((frightenedEffect.duration._worldTime + frightenedEffect.duration.secondsRemaining) < (game.time.worldTime + newValue * 10)) await frightenedEffect.update({ 'duration.value': newValue })
      if (!isStunned) await stunnedChallengeRoll()
    }
    if (actor.system.characteristics.insanity.value === actor.system.characteristics.insanity.max) await this.goingMad()
  }

    async rollFrightened() {
      let actor = this
      const attribute = actor.getAttribute('will')
      const isImmuneToFrightened = actor.isImmuneToAffliction('frightened') ? true : false
      const isStunned = actor.effects.find(e => e.statuses?.has('stunned')) === undefined ? false : true
      const targetNumber = game.settings.get('demonlord', 'optionalRuleDieRollsMode') === 'b' ? 11 : 10
      const fourAndMoreEffect = new ActiveEffect({
        name: game.i18n.localize('DL.FourOrMoreCreaturesInSight'),
        img: 'icons/svg/terror.svg',
        changes: [{
          key: 'system.bonuses.challenge.boons.will',
          value: -1,
          mode: 'add',
        }, ],
        duration : {
          expiry: 'nextChallengeRoll',
          value: 0
        }
      })

      // Nested function
      function ignoreTarget(target) {
        return (game.settings.get('demonlord', 'optionalRuleLevelDependentBane') && ((actor.system?.level >= 3 && actor.system?.level <= 6 && target?.system?.difficulty <= 25) || (actor.system?.level >= 7 && target?.system?.difficulty <= 50)))
      }

      // Nested function
      async function setFrightenedAffliction(durationRoll) {
        const frightenedEffect = foundry.utils.deepClone(CONFIG.statusEffects['frightened'])
        frightenedEffect.statuses = new Set([frightenedEffect.id])
        frightenedEffect.duration.value = durationRoll.total
        frightenedEffect.duration.units = 'rounds'
        frightenedEffect.duration.expiry = null
        await ActiveEffect.create(frightenedEffect, {
          parent: actor,
        })
        await postCustomTextToChat(actor, durationRoll, {
          mode: 'plainTextFrightened'
        }, attribute.key)
      }

      // Nested function
      async function setBanesForWillChalleneRoll(target) {
        if (target.system.willChallengeRollBanes > 0) {
          let willChallengeRollBanesEffect = new ActiveEffect({
            name: game.i18n.localize(`${game.i18n.localize('DL.WillChallengeRollBane')} [${game.i18n.localize('DL.ActionTarget')}]`),
            img: 'icons/svg/terror.svg',
            changes: [{
              key: 'system.bonuses.challenge.boons.will',
              value: (target.system.willChallengeRollBanes)*-1,
              mode: 'add',
            }, ],
            duration : {
              expiry: 'nextChallengeRoll',
              value : 0
            }
          })

          await ActiveEffect.create(willChallengeRollBanesEffect, {
            parent: actor, animate: false
          })
        }
      }

      // Nested function
      async function setBoonsForDarkMagicSpells() {
        // Demon Lord page 111
        let darkMagicSpellsKnown = actor.spells.filter(a => a.system.isDarkMagic)
        if (darkMagicSpellsKnown.length) {
          let darkMagicSpellsKnownEffect = new ActiveEffect({
            name: game.i18n.localize('DL.DarkMagicSpellsKnown'),
            img: 'icons/svg/terror.svg',
            changes: [{
              key: 'system.bonuses.challenge.boons.will',
              value: darkMagicSpellsKnown.length,
              mode: 'add',
            }, ],
            duration : {
              expiry: 'nextChallengeRoll',
              value : 0
            }
          })

          await ActiveEffect.create(darkMagicSpellsKnownEffect, {
            parent: actor, animate: false
          })
        }
      }

      const targets = tokenManager.targets
      if (targets.length === 0) return ui.notifications.warn(game.i18n.localize('DL.DialogWarningTargetNotSelected'))
      if (actor.isImmuneToAffliction('frightened'))
          return ui.notifications.warn(game.i18n.localize('DL.DialogWarningActorImmuneFrightened'))

      if (!game.settings.get('demonlord', 'optionalRuleTraitMode2025')) {
        let isFailed = false
        if (targets.length === 1) {
          if ((!targets[0].actor.system.horrifying && !targets[0].actor.system.frightening) || ignoreTarget(targets[0].actor))
            return ui.notifications.warn(
              game.i18n.format('DL.DialogWarningTargetNeitherFnorH', {
                target: targets[0].actor.name
              }),
            )
          if (this.isFrightenedFrom(targets[0].actor))
            return ui.notifications.warn(
              game.i18n.format('DL.DialogWarningAlreadyMadeWILLFrightened', {
                creature: targets[0].actor.name
              }),
            )

          if (this.isFearRollCompleted(targets[0].actor))
            return ui.notifications.warn(
              game.i18n.format('DL.DialogWarningAlreadyMadeWILL', {
                creature: targets[0].actor.name
              }),
            )
        }

        const validTargetArray = targets.filter(
          target =>
          (target.actor.system.horrifying || target.actor.system.frightening) &&
          !actor.isFearRollCompleted(target.actor) &&
          !ignoreTarget(target.actor),
        )

        let content = '<p>'

        if (validTargetArray.length === 0) return ui.notifications.warn(game.i18n.localize('DL.DialogWarningInvalidTarget'))
        let isHorrifying = false
        let isFrightening = false

        for (const target of validTargetArray) {
          content += `&bull; ${target.actor.name}<br>`
          if (target.actor.system.horrifying && !actor.isFearRollCompleted(target.actor) && !ignoreTarget(target.actor))
            isHorrifying = true
          if (target.actor.system.frightening && !actor.isFearRollCompleted(target.actor) && !ignoreTarget(target.actor))
            isFrightening = true
        }

        if (isHorrifying) isFrightening = false
        content += '</p>'

        if (validTargetArray.length >= 4)
          content += `<div style="color: orange; text-align: center;"><b>${game.i18n.localize(
            'DL.FourOrMoreCreatures',
          )}</b></div>`

        const question = validTargetArray.length === 1 ? game.i18n.localize('DL.DialogDoYouSeeThisCreatureFirstTime') : game.i18n.localize('DL.DialogDoYouSeeTheseCreaturesFirstTime')
        const isLineOfSight = await foundry.applications.api.DialogV2.confirm({
          window: {
            title: game.i18n.localize('DL.FearRoll'),
          },
          content: question + content,
          position: {
            width: 350,
          },
        })

        if (!isLineOfSight) return

        if (validTargetArray.length >= 4 && !isStunned)
          await ActiveEffect.create(fourAndMoreEffect, {
            parent: actor, animate: false
          })

        const isFrightened = actor.effects.find(e => e.statuses?.has('frightened')) === undefined ? false : true
        const durationRoll = actor.system.characteristics.insanity.value ?
          new Roll(`1d3+${actor.system.characteristics.insanity.value}`) :
          new Roll(`1d3`)
        await durationRoll.evaluate()

        if (isFrightening) {
          if (isImmuneToFrightened)
            return ui.notifications.warn(game.i18n.localize('DL.DialogWarningActorImmuneFrightened'))
          if (!isFrightened) {
            if (!isStunned) {
              let roll = await actor.rollAttributeChallenge(attribute, 0, 0, {
                mode: 'frightenedForRounds'
              })
              if (roll.total < targetNumber) {
                await setFrightenedAffliction(durationRoll)
                isFailed = true
              }
            } else {
              ui.notifications.error(game.i18n.localize('DL.AfflictionsStunned'))
              isFailed = true
              await setFrightenedAffliction(durationRoll)
            }
          }
          // Frightened
          else {
            if (!isStunned) {
              await setBoonsForDarkMagicSpells()
              let roll = await actor.rollAttributeChallenge(attribute, 0, 0, {
                mode: 'gained1Insanity',
                legacyMode: true,
              })
              if (roll.total < targetNumber) {
                await this.setInsanityValue(1)
                isFailed = true
              }
            } else {
              ui.notifications.error(game.i18n.localize('DL.AfflictionsStunned'))
              let insanityIncreaseRoll = new Roll('1')
              await insanityIncreaseRoll.evaluate()
              postCustomTextToChat(actor, insanityIncreaseRoll, {
                mode: 'gainedInsanity'
              }, attribute.key)
              await this.setInsanityValue(1)
              isFailed = true
            }
          }
        }

        if (isHorrifying) {
          if (!isStunned) await setBoonsForDarkMagicSpells(actor)
          if (!isFrightened) {
            if (!isStunned) {
              let roll = await actor.rollAttributeChallenge(attribute, 0, 0, {
                mode: 'gained1Insanity',
                legacyMode: true,
              })
              if (roll.total < targetNumber) {
                await this.setInsanityValue(1)
                isFailed = true
              }
            } else {
              let insanityIncreaseRoll = new Roll('1')
              await insanityIncreaseRoll.evaluate()
              postCustomTextToChat(actor, insanityIncreaseRoll, {
                mode: 'gainedInsanity'
              }, attribute.key)
              await this.setInsanityValue(1)
              ui.notifications.error(game.i18n.localize('DL.AfflictionsStunned'))
              isFailed = true
            }
          }
          // Frightened
          else {
            if (!isStunned) {
              let roll = await actor.rollAttributeChallenge(attribute, 0, 0, {
                mode: 'horrifying2025',
                rollFormula: '1d3',
                legacyMode: true,
              })
              let insanityIncreaseRoll = new Roll('1d3')
              await insanityIncreaseRoll.evaluate()
              if (roll.total < targetNumber) {
                postCustomTextToChat(actor, insanityIncreaseRoll, {
                  mode: 'gainedInsanity'
                }, attribute.key)
                await this.setInsanityValue(insanityIncreaseRoll.total)
                isFailed = true
              }
            } else {
              ui.notifications.error(game.i18n.localize('DL.AfflictionsStunned'))
              let insanityIncreaseRoll = new Roll('1d3')
              await insanityIncreaseRoll.evaluate()
              postCustomTextToChat(actor, insanityIncreaseRoll, {
                mode: 'gainedInsanity'
              }, attribute.key)
              await this.setInsanityValue(insanityIncreaseRoll.total)
              isFailed = true
            }
          }
        }

        for (const target of validTargetArray) {
          if (isFailed) {

            let effect = actor.effects.find(e => e.statuses?.has('frightened'))
            const seesFrighteningSource = new ActiveEffect({
              name: game.i18n.format('DL.FrightenedBy', {
                creature: target.actor.name
              }),
              img: 'systems/demonlord/assets/icons/effects/eye-target.svg',
              flags: {
                demonlord: {
                  FrightenedFromActoruuid: target.actor.uuid,
                  sourceType: "character",
                },
              },
              duration: {
                value: effect.duration.value,
                units: effect.duration.units,
                expiry: null
              },
              description: game.i18n.format('DL.FrightenedYou', {
                creature: target.actor.name
              }),
              origin: target.actor.uuid
            })

            await ActiveEffect.create(seesFrighteningSource, {
              parent: actor, animate: false
            })
          }

          const imuneToFrightenedEffect = new ActiveEffect({
            name: game.i18n.format('DL.FearRollAgainst', {
              creature: target.actor.name
            }),
            img: 'systems/demonlord/assets/ui/other-svg/dice-twenty-faces-twenty.svg',
            duration: {
              expiry: 'restComplete',
              value: 0,
            },
            origin: target.actor.uuid
          })

          await ActiveEffect.create(imuneToFrightenedEffect, {
            parent: actor,
          })
        }
      }
      // Horrifying2025
      else {
        let roll
        if (targets.length === 1) {
          if (!targets[0].actor.system.horrifying || ignoreTarget(targets[0].actor))
            return ui.notifications.warn(
              game.i18n.format('DL.DialogWarningTargetNotHorrifying', {
                target: targets[0].actor.name
              }),
            )
          if (this.isFearRollCompleted(targets[0].actor))
            return ui.notifications.warn(
              game.i18n.format('DL.DialogWarningAlreadyMadeWILL', {
                creature: targets[0].actor.name,
                trait: game.i18n.localize('DL.CreatureHorrifying').toLowerCase()
              }),
            )
          if (this.isFrightenedFrom(targets[0].actor))
            return ui.notifications.warn(
              game.i18n.format('DL.DialogWarningAlreadyMadeWILLFrightened', {
                creature: targets[0].actor.name
              }),
            )
        }
        let content = '<p>'

        const validTargetArray = targets.filter(
          target =>
          !(
            !target.actor.system.horrifying ||
            ignoreTarget(target.actor) ||
            actor.isFrightenedFrom(target.actor) ||
            actor.isFearRollCompleted(target.actor)
          ),
        )
        if (validTargetArray.length === 0) return ui.notifications.warn(game.i18n.localize('DL.DialogWarningInvalidTarget'))
        for (const target of validTargetArray) {
          content += `&bull; ${target.actor.name}<br>`
        }

        content += '</p>'

        const question = validTargetArray.length === 1 ? game.i18n.localize('DL.DialogDoYouStartYourTurnWithLOSCreature') : game.i18n.localize('DL.DialogDoYouStartYourTurnWithLOSCreatures')
        const isLineOfSight = await foundry.applications.api.DialogV2.confirm({
          window: {
            title: game.i18n.localize('DL.FearRoll'),
          },
          content: question + content,
          position: {
            width: 500,
          },
        })

        if (!isLineOfSight) return

        for (const target of validTargetArray) {
          await setBoonsForDarkMagicSpells(actor)
          await setBanesForWillChalleneRoll(target.actor)
          const rollFormula = this.parseRollFormula(target.actor)

          if (!rollFormula || parseInt(rollFormula) == 0) {
            roll = await actor.rollAttributeChallenge(attribute, 0, 0, {
              mode: 'horrifying2025',
              target: target,
              rollFormula: null,
            })
            if (roll.total < targetNumber) {
              if (!this.effects.find(e => e.statuses?.has('frightened'))) {
                const frightenedEffect = foundry.utils.deepClone(CONFIG.statusEffects['frightened'])
                frightenedEffect.statuses = new Set([frightenedEffect.id])
                await ActiveEffect.create(frightenedEffect, {
                  parent: actor,
                })
              }
            }
          } else {
            if (!isStunned) {
              roll = await actor.rollAttributeChallenge(attribute, 0, 0, {
                mode: 'horrifying2025',
                target: target,
                rollFormula: rollFormula,
              })
              if (roll.total < targetNumber) {
                let insanityIncreaseRoll = new Roll(rollFormula)
                await insanityIncreaseRoll.evaluate()

                const numberRegex = /^\d+$/
                if (!numberRegex.test(rollFormula))
                  postCustomTextToChat(
                    actor,
                    insanityIncreaseRoll,
                    {
                      mode: 'gainedInsanity',
                    },
                    attribute.key,
                  )
                await this.setInsanityValue(insanityIncreaseRoll.total)
              }
            } else {
              ui.notifications.error(game.i18n.localize('DL.AfflictionsStunned'))
              let insanityIncreaseRoll = new Roll(rollFormula)
              await insanityIncreaseRoll.evaluate()
              postCustomTextToChat(
                actor,
                insanityIncreaseRoll,
                {
                  mode: 'gainedInsanity',
                },
                attribute.key,
              )
              await this.setInsanityValue(insanityIncreaseRoll.total)
              // Actor is stunned does not have a FAILED challenge roll, let's simulate one
              roll = new Roll('1')
              await roll.evaluate()
            }
          }

          if (roll.total >= targetNumber) {
            const imuneToFrightenedEffect = new ActiveEffect({
              name: game.i18n.format('DL.FearRollAgainst', {
                creature: target.actor.name
              }),
              img: 'systems/demonlord/assets/ui/other-svg/dice-twenty-faces-twenty.svg',
              duration : {
                units : "rounds",
                value: 6,
                expiry: null
              },
              flags: {
                demonlord: {
                  immuneToActoruuid: target.actor.uuid,
                  sourceType: "character",
                },
              },
              description: game.i18n.format('DL.ImmuneToHorrifyingOneMinute', {
                creature: target.actor.name
              }),
              origin: target.actor.uuid
            })

            await ActiveEffect.create(imuneToFrightenedEffect, {
              parent: actor,
            })
          } else {
            const seesFrighteningSource = new ActiveEffect({
              name: game.i18n.format('DL.FrightenedBy', {
                creature: target.actor.name
              }),
              img: 'systems/demonlord/assets/icons/effects/eye-target.svg',
              duration: {
                expiry: 'restComplete',
                value: 0,
              },
              flags: {
                demonlord: {
                  FrightenedFromActoruuid: target.actor.uuid,
                  sourceType: "character",
                },
              },
              description: game.i18n.format('DL.FrightenedYou', {
                creature: target.actor.name
              }),
              origin: target.actor.uuid
            })

            await ActiveEffect.create(seesFrighteningSource, {
              parent: actor, animate: false
            })
          }
        }
      }
    }

  async createItemCreate(event) {
    event.preventDefault()

    const header = event.currentTarget
    // Get the type of item to create.
    const type = header.dataset.type
    // Grab any data associated with this control.
    const data = foundry.utils.duplicate(header.dataset)
    // Prepare the item object.
    const itemData = {
      name: `New ${type.capitalize()}`,
      type: type,
      data: data,
    }

    // Remove the type from the dataset since it's in the itemData.type prop.
    delete itemData.type

    // Finally, create the item!
    return await this.createItem(itemData)
  }

  showItemInfo(item) {
    const uses = parseInt(item.system?.enchantment?.uses?.value) || 0
    const usesmax = parseInt(item.system?.enchantment?.uses?.max) || 0

    const usesText = game.i18n.localize('DL.SpellCastingsUses') + ': ' + uses + ' / ' + usesmax

    var templateData = {
      actor: this,
      item: {
        data: item,
        name: item.name,
      },
      data: {
        uses: {
          value: usesText,
        },
        healing: {
          value: item.system?.healingoption,
        },
      },
    }

    const chatData = {
      user: game.user.id,
      speaker: {
        actor: this.id,
        token: this.token,
        alias: this.name,
      },
    }

    const messageMode = game.settings.get('core', 'messageMode')
    if (['gm', 'blind'].includes(messageMode)) {
      chatData.whisper = ChatMessage.getWhisperRecipients('GM')
    }

    const template = 'systems/demonlord/templates/chat/enchantment.hbs'
    foundry.applications.handlebars.renderTemplate(template, templateData).then(async content => {
      chatData.content = content
      await ChatMessage.create(chatData)
    })
  }

  getTargetNumber(item) {
    let targetNumber
    game.user.targets.forEach(async target => {
      const targetActor = target.actor
      if (targetActor) {
        let againstSelectedAttribute = item.system.action?.against?.toLowerCase()

        if (againstSelectedAttribute == undefined) {
          againstSelectedAttribute = item.system.action?.against?.toLowerCase()
        }

        if (againstSelectedAttribute == 'defense') {
          targetNumber = targetActor.system?.characteristics?.defense
        } else {
          targetNumber = targetActor.system?.attributes[againstSelectedAttribute]?.value
        }
      }
    })

    return targetNumber
  }

  /* -------------------------------------------- */

  async activateTalent(talent, setActive) {
    let uses = parseInt(talent.system.uses?.value) || 0
    const usesmax = parseInt(talent.system.uses?.max) || 0

    if (usesmax > 0 && uses < usesmax)
      return await talent.update({'system.uses.value': ++uses, 'system.addtonextroll': setActive}, {parent: this})
  }

  async deactivateTalent(talent, decrement = 0, onlyTemporary = false) {
    if (onlyTemporary && !talent.system.uses?.max) return
    let uses = talent.system.uses?.value || 0
    uses = Math.max(0, uses - decrement)
    return await talent.update({'system.uses.value': uses, 'system.addtonextroll': false}, {parent: this})
  }

  /* -------------------------------------------- */

  async addDamageToTarget(damage) {
    await Promise.all(game.user.targets.map(async target => {
      const currentDamage = parseInt(target.actor.system.characteristics.health.value)
      await target?.actor.update({
        'system.characteristics.health.value': currentDamage + damage,
      })
    }))
  }

  async expendFortune(awarded = false) {
    const actor = this
    if (awarded) postCustomTextToChat(actor, null, { mode: 'fortuneAwarded' }, null)
    else postCustomTextToChat(actor, null, { mode: 'fortuneExpended' }, null)
  }

  async restActor(restTime, magicRecovery, talentRecovery, healing) {
    // Reset talent and spell uses
    let talentData = this.items.filter(i => i.type === 'talent')
    let spellData = this.items.filter(i => i.type === 'spell' && i.system.castings.regainOnRest)
    if(talentRecovery) talentData = talentData.map(t => ({_id: t.id, 'system.uses.value': 0}))
    if(magicRecovery) spellData = spellData.map(s => ({_id: s.id, 'system.castings.value': 0}))
    await this.updateEmbeddedDocuments('Item', [...talentData, ...spellData])

    if(healing) {
      await this.applyHealing(true)
      if (restTime === 24) this.applyHealing(true)
    }

    await this.expireEffectsWithSpecialDurations(['restComplete']) 

    postRestToChat(this, restTime, magicRecovery, talentRecovery, healing)
  }

  async applyHealing(fullHealingRate) {
    let rate = this.system.characteristics.health?.healingrate || 0
    rate = fullHealingRate ? rate : rate / 2
    return await this.increaseDamage(-rate)
  }

  async increaseDamage(increment) {
    const health = this.system.characteristics.health
    const newHp = Math.max(0, Math.min(health.max, Math.floor(health.value + increment)))

    if (increment > 0) {
      // Check if hit is an instant death
      if (increment >= health.max) {
        await findAddEffect(this, 'dead', true)
      }

      // If character is incapacitated, die
      else if (this.effects.find(e => e.statuses.has("incapacitated"))) {
        await findAddEffect(this, 'dead', true)
      }
    }

    return this.update({
      'system.characteristics.health.value': newHp
    })
  }

  async increaseCorruption(increment) {
    const corruption = this.system.characteristics.corruption
    const newCorruption = Math.max(0, Math.floor(corruption.value + increment))

    if (corruption.immune) {
      ui.notifications.warn(game.i18n.localize('DL.DialogWarningActorDamageImmune'));
    }

    return this.update({
      'system.characteristics.corruption.value': newCorruption
    })
  }

  async increaseInsanity(increment) {
    const insanity = this.system.characteristics.insanity
    const newInsanity = Math.max(0, Math.min(insanity.max, Math.floor(insanity.value + increment)))

    if (insanity.immune) {
      ui.notifications.warn(game.i18n.localize('DL.DialogWarningActorDamageImmune'));
    }

    return this.update({
      'system.characteristics.insanity.value': newInsanity
    })
  }

  async setUsesOnSpells() {
    const power = this.system.characteristics.power
    const diff = []
    this.items
      .filter(i => i.type === 'spell')
      .map(s => {
        // The castings on this spell have been set by the user, skip the calculation
        if (s.system.castings.ignoreCalculation) return
        const rank = s.system.rank
        const currentMax = s.system.castings.max
        const newMax = CONFIG.DL.spellUses[power]?.[rank] ?? 0
        if (currentMax !== newMax) diff.push({_id: s.id, 'system.castings.max': newMax})
      })
    if (diff.length > 0) return await this.updateEmbeddedDocuments('Item', diff)
  }

  async setEncumbrance() {
    if (game.settings.get('demonlord', 'ignoreEncumbrance') || this.type != 'character') return
    const armors = this.items.filter(i => i.type === 'armor')
    const notMetItemNames = armors
      .filter(a => a.system.requirement?.minvalue > (this.getAttribute(a.system.requirement?.attribute)?.value + this.getAttribute(a.system.requirement?.attribute)?.requirementModifier) && a.system.wear)
      .map(a => a.name)
    return await DLActiveEffects.addEncumbrance(this, notMetItemNames)
  }

  async handleHealthChange() {
    if (this.type === 'vehicle') return // Ignore vehicles
    if (this.effects.find(e => e.statuses.has("dead"))) return // Character is dead
    const hp = this.system.characteristics.health

    // Incapacitated
    if (hp.value >= hp.max) await findAddEffect(this, 'incapacitated')
    else await findDeleteEffect(this, 'incapacitated')

    // Injured
    if (hp.value >= (hp.max / 2)) {
      await findAddEffect(this, 'injured')
      await this.update({ 'system.characteristics.health.injured': true})
    } else {
      await findDeleteEffect(this, 'injured')
      await this.update({ 'system.characteristics.health.injured': false})
    }
  }

  isImmuneToAffliction(affliction) {
    return this.appliedEffects.filter(e => !e.disabled).some(e => e.changes.some(c => c.key == 'system.bonuses.immune.affliction' && c.value == affliction))
  }

  getSizeFromString(sizeString) {
    let result = 0
    if (Array.isArray(sizeString)) sizeString = sizeString[0]
    if (sizeString.toString().includes("/")) {
      const [numerator, denominator] = sizeString.split("/")
      result = parseInt(numerator) / parseInt(denominator)
    } else if (['½', '¼', '⅛'].includes(sizeString)) {
      switch (sizeString) {
        case '½':
          result = 0.5
          break
        case '¼':
          result = 0.25
          break
          case '⅛':
            result = 0.125
          break
      }
    } else {
      result = parseFloat(sizeString)
    }

    return result
  }

  getSizeFromNumber(sizeNumber) {
    // Calculate string if fraction
    if (sizeNumber >= 1) {
      return Math.floor(sizeNumber).toString()
    } else if (sizeNumber >= 0.5) {
      return "1/2";
    } else if (sizeNumber >= 0.25) {
      return "1/4";
    } else if (sizeNumber >= 0.125) {
      return "1/8";
    } else if (sizeNumber >= 0.0625) {
      return "1/16";
    } else if (sizeNumber >= 0.03125) {
      return "1/32";
    }
  }

  /**
   * Modified version of the awesome transformation from https://github.com/foundryvtt/dnd5e/blob/6.0.x/module/documents/actor/actor.mjs
   * Big thanks to Andrew Clayton
  **/

  get isTransformed() {
    return this.getFlag('demonlord', 'isTransformed') || false
  }

  async transformInto(source, settings, options = {}) {
    const changeKeyShortList = ['system.attributes', 'system.characteristics']
    let changeKeyList = Object.keys(this.system.characteristics)
      .map(x => `system.characteristics.${x}`)
      .concat(Object.keys(this.system.attributes).map(x => `system.attributes.${x}`))
    const startsWithAny = (inputString, arrayToRemove) => arrayToRemove.some(w => inputString.startsWith(w))
    const attributes = {}
    const characteristics = {}

    //Nested Function
    function listChangeKeys(effect, changeKeys, remove = true) {
      let filteredChanges = []
      effect.system.changes.forEach(c => {
        if (remove && !startsWithAny(c.key, changeKeys)) filteredChanges.push(c)
        if (!remove && startsWithAny(c.key, changeKeys)) filteredChanges.push(c)
      })
      return filteredChanges
    }

    // eslint-disable-next-line no-shadow
    async function createTransformationItem(actor, transferItems, attributes, characteristics) {
      const tItem = new Item({
        name: 'Transform',
        type: 'transformation',
        img: 'icons/magic/time/arrows-circling-green.webp',
      })
      const allowedTypes = ['spell', 'language', 'profession']
      const transformations = await actor.createEmbeddedDocuments('Item', [tItem])
      const transformation = transformations[0]
      const itemData = foundry.utils.duplicate(tItem)
      for (const transferItem of transferItems) {
        if (!allowedTypes.includes(transferItem.type)) continue
        let group = `${transferItem.type}s`
        const item = transferItem.toObject()
        const levelItem = {}
        levelItem._id = item._id
        levelItem.name = item.name
        levelItem.description = item.system.description
        levelItem.system = item.system
        levelItem.img = item.img
        itemData.system[group].push(levelItem)
      }

      if (attributes.strength != undefined) itemData.system.attributes.strength = attributes.strength * -1
      if (attributes.strengthImmune != undefined) itemData.system.attributes.strengthImmune = attributes.strengthImmune
      if (attributes.agility != undefined) itemData.system.attributes.agility = attributes.agility * -1
      if (attributes.agilityImmune != undefined) itemData.system.attributes.agilityImmune = attributes.agilityImmune
      if (attributes.intellect != undefined) itemData.system.attributes.intellect = attributes.intellect * -1
      if (attributes.intellectImmune != undefined)
        itemData.system.attributes.intellectImmune = attributes.intellectImmune
      if (attributes.will != undefined) itemData.system.attributes.will = attributes.will * -1
      if (attributes.willImmune != undefined) itemData.system.attributes.willImmune = attributes.willImmune

      if (characteristics.health != undefined) itemData.system.characteristics.health = characteristics.health
      if (characteristics.healingRate != undefined)
        itemData.system.characteristics.healingrate = characteristics.healingRate
      if (characteristics.perception != undefined)
        itemData.system.characteristics.perception = characteristics.perception

      await transformation.update(itemData)
      let iArray = []
      for (const transferItem of transferItems) {
        if (!allowedTypes.includes(transferItem.type)) continue
        const item = transferItem.toObject()
        item.flags.demonlord = {
          nestedItemId: item._id,
          parentItemId: transformation._id,
          levelRequired: 0,
        }
        iArray.push(item)
      }
      actor.createEmbeddedDocuments('Item', iArray)
    }

    // Get the original Actor data and the new source data
    const o = this.toObject()
    o.flags.demonlord = o.flags.demonlord || {}
    o.flags.demonlord.transformOptions = {
      ...settings.toObject(),
    }
    const sourceData = source.toObject()

    if (settings.has('keep.self')) {
      o.img = sourceData.img
      o.name = `${o.name} (${game.i18n.localize('DL.TransformationApperanceOnly')})`
      if (source.type === 'character') o.system.appearance = sourceData.system.appearance
    }

    // Prepare new data to merge from the source
    const d = foundry.utils.mergeObject(
      foundry.utils.deepClone({
        type: source.type,
        name: `${o.name} (${sourceData.name})`,
        system: sourceData.system,
        items: sourceData.items,
        effects:
          source.type === 'character'
            ? sourceData.effects
            : sourceData.effects.filter(e => e.flags.demonlord?.sourceType != 'ancestry'),
        img: sourceData.img,
        ownership: o.ownership,
        folder: o.folder,
        flags: o.flags,
        prototypeToken: {
          texture: {},
          sight: {},
          detectionModes: [],
        },
      }),
      settings.has('keep.self') ? o : {},
    )

    // Token appearance updates
    const tokenPropsFromSource = ['width', 'height', 'alpha', 'lockRotation', 'ring']
    const tokenTexturePropsFromSource = ['offsetX', 'offsetY', 'scaleX', 'scaleY', 'src', 'tint']
    const tokenPropsFromSelf = ['bar1', 'bar2', 'displayBars', 'displayName', 'actorLink', 'disposition']
    const tokenPropsPreserved = ['rotation', 'elevation', 'hidden', 'level']
    const tokenPropsSelfPreserved = [...tokenPropsFromSelf, ...tokenPropsPreserved]

    for (const k of tokenPropsFromSource) {
      d.prototypeToken[k] = sourceData.prototypeToken[k]
    }
    for (const k of tokenTexturePropsFromSource) {
      d.prototypeToken.texture[k] = sourceData.prototypeToken.texture[k]
    }
    for (const k of tokenPropsSelfPreserved) {
      d.prototypeToken[k] = o.prototypeToken[k]
    }

    if (!settings.has('keep.self')) {
      d.items = d.items.filter(i => !['language', 'profession', 'spell'].includes(i.type))

      const sightSource = settings.has('keep.vision') ? o.prototypeToken : sourceData.prototypeToken
      for (const k of [
        'range',
        'angle',
        'visionMode',
        'color',
        'attenuation',
        'brightness',
        'saturation',
        'contrast',
      ]) {
        d.prototypeToken.sight[k] = sightSource.sight[k]
      }
      d.prototypeToken.sight.enabled = o.prototypeToken.sight.enabled
      d.prototypeToken.detectionModes = sightSource.detectionModes

      //Keep AEs for each attributes and characterstics
      const tempEffects = this.effects.filter(e => e.duration.value != Infinity)
      const effectArray = []

      tempEffects.forEach(effect => {
        const cks = listChangeKeys(effect, changeKeyShortList, false)
        cks.forEach(ck => {
          if (ck.type === 'add')
            effectArray.push({
              key: ck.key,
              value: ck.value,
            })
        })
      })

      const changkeysAggregated = Object.values(
        effectArray.reduce((agg, changes) => {
          if (agg[changes.key] === undefined)
            agg[changes.key] = {
              changes: changes.key,
              value: 0,
            }
          agg[changes.key].value += +changes.value
          return agg
        }, {}),
      )

      // Physical
      if (settings.has('keep.physical')) {
        const strengthChangeKey = changkeysAggregated.find(ck => ck.changes === 'system.attributes.strength.value')
        const strengthModifier = strengthChangeKey === undefined ? 0 : strengthChangeKey.value
        const agilityChangeKey = changkeysAggregated.find(ck => ck.changes === 'system.attributes.agility.value')
        const agilityModifier = agilityChangeKey === undefined ? 0 : agilityChangeKey.value
        attributes.strength =
          source.system.attributes.strength.value - this.system.attributes.strength.value + strengthModifier
        d.system.attributes.strength.immune = this.system.attributes.strength.immune
        attributes.agility =
          source.system.attributes.agility.value - this.system.attributes.agility.value + agilityModifier
        d.system.attributes.agility.immune = this.system.attributes.agility.immune
        changeKeyList = changeKeyList.filter(
          el => !startsWithAny(el, ['system.attributes.strength', 'system.attributes.agility']),
        )
      }

      // Mental
      if (settings.has('keep.mental')) {
        const intellectChangeKey = changkeysAggregated.find(ck => ck.changes === 'system.attributes.intellect.value')
        const intellectModifier = intellectChangeKey === undefined ? 0 : intellectChangeKey.value
        const willChangeKey = changkeysAggregated.find(ck => ck.changes === 'system.attributes.will.value')
        const willModifier = willChangeKey === undefined ? 0 : willChangeKey.value
        attributes.intellect =
          source.system.attributes.intellect.value - this.system.attributes.intellect.value + intellectModifier
        d.system.attributes.intellect.immune = this.system.attributes.intellect.immune
        attributes.will = source.system.attributes.will.value - this.system.attributes.will.value + willModifier
        d.system.attributes.will.immune = this.system.attributes.will.immune
        changeKeyList = changeKeyList.filter(
          el => !startsWithAny(el, ['system.attributes.intellect', 'system.attributes.will']),
        )
      }

      if (settings.has('keep.perception')) {
        characteristics.perception = this.system.attributes.perception.value
        characteristics.perceptionImmune = this.system.attributes.perception.immune
        changeKeyList = changeKeyList.filter(el => !startsWithAny(el, ['system.attributes.perception']))
      } else characteristics.perception = sourceData.system.attributes.perception.value

      // Health
      if (settings.has('keep.health')) {
        d.system.characteristics.health = this.system.characteristics.health
        d.system.characteristics.health.maxBase = this.system.characteristics.health.max
        changeKeyList = changeKeyList.filter(el => !startsWithAny(el, ['system.characteristics.health']))
      }

      const ownEffects = o.effects.filter(
        e => !['path', 'ancestry'].includes(e.flags?.demonlord?.sourceType) || e.duration.value != null,
      )
      ownEffects.forEach(e => {
        if (!e.disabled) {
          const updateData = listChangeKeys(e, changeKeyList)
          if (updateData.length != e.system.changes.length) e.system.changes = updateData
        }
      })
      d.effects = d.effects.concat(ownEffects)
    }

    let transferItems = []
    if (settings.has('keep.languages'))
      transferItems = transferItems.concat(this.items.filter(i => i.type === 'language'))
    if (settings.has('keep.professions'))
      transferItems = transferItems.concat(this.items.filter(i => i.type === 'profession'))
    if (settings.has('keep.spells'))
      transferItems = transferItems.concat(
        this.items.items.filter(i => {
          if (i.type === 'spell') {
            i.flags.demonlord.transformed = true
            return i
          }
        }),
      )

    // Set a random image if source is configured that way
    if (sourceData.prototypeToken.randomImg) {
      const images = await source.getTokenImages()
      d.prototypeToken.texture.src = images[Math.floor(Math.random() * images.length)]
    }

    // Set new data flags
    if (!this.isTransformed || !d.flags.demonlord.originalActor) d.flags.demonlord.originalActor = this.id
    d.flags.demonlord.isTransformed = true

    // Gather previous actor data
    const previousActorIds = this.getFlag('demonlord', 'previousActorIds') || []
    previousActorIds.push(this._id)
    foundry.utils.setProperty(d.flags, 'demonlord.previousActorIds', previousActorIds)

    // If `renderSheet` isn't specified, only render if non-transformed sheet is open
    options.renderSheet ??= this.sheet?.rendered ?? false

    // Update unlinked Tokens, and grab a copy of any actorData adjustments to re-apply
    if (this.isToken) {
      const tokenData = d.prototypeToken
      delete d.prototypeToken
      for (const k of tokenPropsSelfPreserved) {
        tokenData[k] = this.token[k]
      }
      if (settings.has('keep.self')) {
        tokenData.name = `${this.token.name} (${game.i18n.localize('DL.TransformationApperanceOnly')})`
      } else {
        tokenData.name = `${this.token.name} (${sourceData.name})`
      }

      if (!this.token.flags.demonlord?.previousActorData) {
        const previousActorData = this.token.delta.toObject()
        const previousTokenData = {
          texture: {},
        }
        for (const k of [...tokenPropsFromSource, ...tokenPropsFromSelf, 'name']) {
          previousTokenData[k] = this.token[k]
        }
        for (const k of tokenTexturePropsFromSource) {
          previousTokenData.texture[k] = this.token.texture[k]
        }
        foundry.utils.setProperty(tokenData, 'flags.demonlord.previousActorData', previousActorData)
        foundry.utils.setProperty(tokenData, 'flags.demonlord.previousTokenData', previousTokenData)
      }
      await this.sheet?.close()

      const update = await this.token.update(tokenData)
      if (source.type != 'character') {
        await this.token.actor.update({
          type: 'creature',
          system: _replace(d.system),
        })
      }
      const parentItems = o.items.filter(i => {
        if (i.flags.demonlord?.parentItemId == null) return true
      })
      const itemIds = [...new Set(parentItems.map(i => i._id))]
      await this.token.actor.deleteEmbeddedDocuments('Item', itemIds)
      await this.token.actor.update(d)
      await createTransformationItem(this.token.actor, transferItems, attributes, characteristics)
      if (options.renderSheet) this.sheet?.render(true)
      return update
    }

    // Close sheet for non-transformed Actor
    await this.sheet?.close()

    // Create new Actor with transformed data
    d.prototypeToken.actorLink = true
    const newActor = await this.constructor.create(d)
    await createTransformationItem(newActor, transferItems, attributes, characteristics)

    // Update placed Token instances
    const tokens = this.getActiveTokens(true)
    const updates = tokens.map(t => {
      const newTokenData = foundry.utils.deepClone(d.prototypeToken)
      newTokenData._id = t.id
      newTokenData.actorId = newActor.id
      newTokenData.actorLink = true
      for (const k of tokenPropsSelfPreserved) {
        newTokenData[k] = t.document[k]
      }
      if (settings.has('keep.self')) {
        newTokenData.name = `${t.document.name} (${game.i18n.localize('DL.TransformationApperanceOnly')})`
      } else {
        newTokenData.name = `${t.document.name} (${sourceData.name})`
      }

      const dOriginalActor = foundry.utils.getProperty(d, 'flags.demonlord.originalActor')
      foundry.utils.setProperty(newTokenData, 'flags.demonlord.originalActor', dOriginalActor)
      foundry.utils.setProperty(newTokenData, 'flags.demonlord.isTransformed', true)
      if (!t.document.flags.demonlord?.previousTokenData) {
        const previousTokenData = {
          texture: {},
        }
        for (const k of [...tokenPropsFromSource, ...tokenPropsFromSelf, 'name']) {
          previousTokenData[k] = t.document[k]
        }
        for (const k of tokenTexturePropsFromSource) {
          previousTokenData.texture[k] = t.document.texture[k]
        }
        foundry.utils.setProperty(newTokenData, 'flags.demonlord.previousTokenData', previousTokenData)
      }
      return newTokenData
    })

    if (options.renderSheet) newActor.sheet?.render(true)
    return canvas.scene?.updateEmbeddedDocuments('Token', updates)
  }

  async revertOriginalForm(options = {}) {
    if (!this.isTransformed) return
    if (!this.isOwner) return ui.notifications.warn(game.i18n.localize('DL.TransformationNoOwnership'))

    const transformOptions = Object.values(this.getFlag('demonlord', 'transformOptions'))
    const previousActorIds = this.getFlag('demonlord', 'previousActorIds') ?? []
    const isRendered = this.sheet.rendered

    // Obtain a reference to the original actor
    const original = game.actors.get(this.getFlag('demonlord', 'originalActor'))

    const update = {}

    // Nested function
    async function adjustSpellCastingValue(sourceActor, targetActor) {
      const spellUpdate = []
      sourceActor.items
        .filter(i => i.type === 'spell')
        .forEach(s => {
          const spellItem = targetActor.items.find(
            i => i.type === 'spell' && i.name === s.name && i.flags.demonlord.transformed,
          )
          if (spellItem) spellUpdate.push({ _id: spellItem._id, 'system.castings.value': s.system.castings.value })
        })
      if (spellUpdate.length > 0) await targetActor.updateEmbeddedDocuments('Item', spellUpdate)
    }

    if (transformOptions.includes('keep.health')) {
      foundry.utils.setProperty(update, 'system.characteristics.health.value', this.system.characteristics.health.value)
      foundry.utils.setProperty(
        update,
        'system.characteristics.health.injured',
        this.system.characteristics.health.injured,
      )
    }

    // If we are reverting an unlinked token, grab the previous actorData, and create a new token
    if (this.isToken) {
      const baseActor = original ? original : game.actors.get(this.token.actorId)
      if (!baseActor)
        return ui.notifications.warn(game.i18n.localize('DL.TransformationNoOriginalActor'), {
          format: { reference: this.getFlag('demonlord', 'originalActor') },
        })

      const prototypeTokenData = (await baseActor.getTokenDocument()).toObject()
      const actorData = this.token.getFlag('demonlord', 'previousActorData')
      foundry.utils.mergeObject(actorData, update)
      const tokenUpdate = this.token.toObject()
      actorData._id = tokenUpdate.delta._id
      tokenUpdate.delta = actorData

      foundry.utils.mergeObject(tokenUpdate, this.token.getFlag('demonlord', 'previousTokenData'))
      tokenUpdate.sight = prototypeTokenData.sight
      tokenUpdate.detectionModes = prototypeTokenData.detectionModes
      delete tokenUpdate.flags.demonlord.previousActorData
      delete tokenUpdate.flags.demonlord.previousTokenData

      await this.sheet.close()
      const token = await TokenDocument.implementation.create(tokenUpdate, { parent: this.token.parent, render: true })
      await this.token.delete({ replacements: { [this.token._id]: token.uuid } })

      if (transformOptions.includes('keep.spells')) {
        await adjustSpellCastingValue(this, token.actor)
      }

      if (isRendered && options.renderSheet) token.actor?.sheet?.render(true)
      return token
    }

    if (!original)
      return ui.notifications.warn(game.i18n.localize('DL.TransformationNoOriginalActor'), {
        format: { reference: this.getFlag('demonlord', 'originalActor') },
      })

    if (transformOptions.includes('keep.spells')) {
      await adjustSpellCastingValue(this, original)
    }

    // Get the Tokens which represent this actor
    if (canvas.ready) {
      const tokens = this.getActiveTokens(true)
      const tokenData = (await original.getTokenDocument()).toObject()
      const tokenUpdates = tokens.map(t => {
        // eslint-disable-next-line no-shadow
        const update = foundry.utils.deepClone(tokenData)
        update._id = t.id
        foundry.utils.mergeObject(update, t.document.getFlag('demonlord', 'previousTokenData'))
        delete update.x
        delete update.y
        delete update.elevation
        delete update.hidden
        delete update.rotation
        delete update.level
        return update
      })
      await canvas.scene.updateEmbeddedDocuments('Token', tokenUpdates, { diff: false, recursive: false })
    }

    const transformedActorIds = previousActorIds
      .filter(
        id =>
          id !== original.id && // Is not original Actor Id
          game.actors?.get(id), // Actor still exists
      )
      .concat([this.id]) // Add this id
    // Delete the transformed version(s) of the actor, if possible
    if (game.user.isGM) {
      await Actor.implementation.deleteDocuments(transformedActorIds)
    } else {
      // Remove the flags
      const actorUpdates = transformedActorIds
        .filter(id => game.actors.get(id).isOwner)
        .map(p => {
          return { _id: p, 'flags.demonlord': { isTransformed: _del, previousActorIds: _del } }
        })
      await Actor.implementation.updateDocuments(actorUpdates)

      if (isRendered) this.sheet?.close()
    }
    if (!foundry.utils.isEmpty(update)) await original.update(update, { demonlord: { concentrationCheck: false } })
    if (isRendered && options.renderSheet) original.sheet?.render(isRendered)
    return original
  }
}
