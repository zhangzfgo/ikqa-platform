export const levelName = { public: '公开', internal: '内部', confidential: '受限' };
export const roleName = { staff: '业务人员', analyst: '分析人员', knowledge_admin: '知识管理员', admin: '系统管理员' };
export const materialStatusName = { active: '有效', revising: '修订中', offline: '已下线', merged: '已合并' };
export const statusName = { ...materialStatusName, retired: '停用' };
export const outcomeName = { hit: '已引用', low_confidence: '低置信', no_evidence: '未查询到相关知识点', miss: '未查询到相关知识点', denied: '越权拦截', chat: '模型对话' };
export const sourceName = { file: '文件', online: '在线录入', webpage: '网页', batch: '批量入库' };

export function pct(value) {
  return `${Math.round((Number(value) || 0) * 1000) / 10}%`;
}
