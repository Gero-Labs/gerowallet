import { defineComponent } from 'vue';

/**
 * `<i18n-t>` for a component test that doubles `$t` instead of installing vue-i18n:
 * the keypath, then every slot in template order, so what the message is filled
 * with stays in the rendered text. Register it as `components: { 'i18n-t': I18nTStub }`.
 */
export const I18nTStub = defineComponent({
  name: 'I18nTStub',
  props: { keypath: { type: String, required: true } },
  setup: (props, { slots }) => () => [props.keypath, ' ', ...Object.values(slots).flatMap(slot => slot?.() ?? [])],
});
