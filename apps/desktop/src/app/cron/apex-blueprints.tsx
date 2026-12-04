/**
 * hc-1321: APEX's own templates in 定时运行 › 选择模板.
 *
 * The engine plugin `apexnodes-automation-blueprints` (plugins/apexnodes-automation-blueprints)
 * registers APEX's templates: 每天 3 个选题, 对标账号更新提醒, 商品价格和库存监控 and
 * 每周数据复盘. The engine keys a plugin's template `<plugin name>:<key>`, so every one of
 * their keys starts with `apexnodes-automation-blueprints:`. Product mode
 * (`$singleThreadMode`: the switch on and not developer mode) offers only templates with
 * that prefix; developer mode and the switch off list the whole engine catalog, upstream's
 * generic templates included, as before. The filter reads the key, never a title: titles
 * are copy (Desktop translates upstream's), the key prefix is the plugin's name.
 *
 * Their link fields are named `*_links` and take one link per line, so they render as a
 * text area in both modes: the single-line input every other text field gets submits the
 * form on Enter and folds a pasted list into one line.
 *
 * tests/plugins/test_apexnodes_automation_blueprints.py reads APEX_BLUEPRINT_PLUGIN and
 * LINKS_FIELD_SUFFIX from this file and checks them against the plugin.
 */

import type { ComponentProps } from 'react'

import { Textarea } from '@/components/ui/textarea'
import type { AutomationBlueprintField } from '@/hermes'

import { BlueprintSlotControl } from './blueprints'

export const APEX_BLUEPRINT_PLUGIN = 'apexnodes-automation-blueprints'
export const LINKS_FIELD_SUFFIX = '_links'

export function isApexBlueprint(key: string): boolean {
  return key.startsWith(`${APEX_BLUEPRINT_PLUGIN}:`)
}

/** The templates 选择模板 offers: only APEX's in product mode, the whole catalog otherwise. */
export function blueprintsForMode<T extends { key: string }>(blueprints: readonly T[], productMode: boolean): T[] {
  return productMode ? blueprints.filter(blueprint => isApexBlueprint(blueprint.key)) : [...blueprints]
}

/** An APEX template's link field: several links, one per line. */
export function isLinksField(blueprintKey: string, field: Pick<AutomationBlueprintField, 'name' | 'type'>): boolean {
  return isApexBlueprint(blueprintKey) && field.type === 'text' && field.name.endsWith(LINKS_FIELD_SUFFIX)
}

/** BlueprintSlotControl, with a text area for an APEX template's link fields. */
export function ApexBlueprintSlotControl({
  blueprintKey,
  ...props
}: ComponentProps<typeof BlueprintSlotControl> & { blueprintKey: string }) {
  const { field, id, onChange, value } = props

  if (!isLinksField(blueprintKey, field)) {
    return <BlueprintSlotControl {...props} />
  }

  return (
    <Textarea
      className="min-h-24"
      id={id}
      onChange={event => onChange(event.target.value)}
      placeholder={field.help || field.label}
      value={value}
    />
  )
}
