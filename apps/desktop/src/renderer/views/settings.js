// 设置：名字、DeepSeek、记忆与备份；以及全局人格与角色。

import { renderLinks } from '../links.js';
import * as persona from './persona.js';

export function render(el, tab, ctx) {
  if (tab === 'persona') return persona.render(el, ctx);
  renderLinks(el, ctx.S, ctx.linkActions);
}
