/** ApexNodes hc-1358: what the remote-media tests look for in a rendered surface. */

// Attributes that make the renderer fetch (an <a href> only goes anywhere on click).
const LOADING_ATTRIBUTES = ['src', 'srcset', 'poster', 'data', 'background']

/** Every attribute under `container` that would fetch an address matching `host`. */
export function loadsFrom(container: ParentNode, host: RegExp): string[] {
  return [...container.querySelectorAll('*')].flatMap(element => {
    const tag = element.tagName.toLowerCase()

    return [...element.attributes]
      .filter(attribute => {
        const name = attribute.name.toLowerCase()
        const loads = LOADING_ATTRIBUTES.includes(name) || (tag !== 'a' && name.endsWith('href'))

        return loads && host.test(attribute.value)
      })
      .map(attribute => `<${tag} ${attribute.name}="${attribute.value}">`)
  })
}

export const remotePlaceholder = (container: ParentNode) =>
  container.querySelector<HTMLElement>('[data-slot="remote-content-placeholder"]')
