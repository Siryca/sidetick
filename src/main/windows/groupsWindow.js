'use strict';

/**
 * 分组管理窗（400×560）：新建 / 重命名 / 删除分组，管理组内自选。
 * 窗口本体交给 FloatingWindow，这里只补一句"贴着面板往上一点"。
 */

const { GROUPS } = require('../../shared/constants');
const { FloatingWindow } = require('./floatingWindow');

class GroupsWindow extends FloatingWindow {
  constructor({ store }) {
    super({
      width: GROUPS.width,
      height: GROUPS.height,
      gap: GROUPS.gap,
      offsetY: 40,
      page: 'groups',
      title: 'SideTick Groups'
    });
    this.store = store;
  }
}

module.exports = { GroupsWindow };
