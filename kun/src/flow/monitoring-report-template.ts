import type { FlowDefinitionV1, FlowNodeRegistryEntryV1 } from '../contracts/flow.js'

const node = (id: string, type: string, label: string, x: number, y = 160) => ({
  id, type, label, position: { x, y }, bindings: {}, config: {},
  policy: { timeoutMs: 120_000, retryAttempts: 1, retryBackoffMs: 1000, errorBehavior: 'fail' as const, concurrencyLimit: 1, resumable: true, breakpoint: false }, disabled: false
})

/** Registry descriptor for the explicit approval-gated IM alert notification node. */
export const MONITORING_IM_ALERT_REGISTRY_ENTRY: FlowNodeRegistryEntryV1 = {
  type: 'railwise.im_alert_notify',
  category: 'output',
  label: 'RailWise IM alert notify',
  inputs: [{ id: 'input', label: 'Input', type: 'json', required: false, multiple: false }],
  outputs: [{ id: 'output', label: 'Output', type: 'json', required: false, multiple: false }],
  requiredCapabilities: ['railwise'],
  available: true
}

/** Registry descriptor for the automated crossing high-frequency express report node. */
export const CROSSING_EXPRESS_REGISTRY_ENTRY: FlowNodeRegistryEntryV1 = {
  type: 'railwise.crossing_express_report',
  category: 'tool',
  label: 'RailWise crossing express report',
  inputs: [{ id: 'input', label: 'Input', type: 'json', required: false, multiple: false }],
  outputs: [{ id: 'output', label: 'Output', type: 'json', required: false, multiple: false }],
  requiredCapabilities: ['railwise'],
  available: true
}

/** Reusable graph definition; adapters are resolved by the same Runtime as the Engineering UI. */
export const MONITORING_REPORT_FLOW_TEMPLATE: Omit<FlowDefinitionV1, 'revision' | 'createdAt' | 'updatedAt'> = {
  schemaVersion: 1, id: 'builtin_monitoring_report', name: 'Monitoring report delivery',
  description: 'Import data, validate quality, analyse trends, generate evidence, request approval, and archive.',
  nodes: [
    node('trigger', 'manual_trigger', '数据导入', 0),
    node('quality', 'railwise.monitoring_data_first_check', '质量校核', 220),
    node('analysis', 'railwise.deformation_rate', '趋势分析', 440),
    node('chart', 'railwise.chart_generator', '图表生成', 660),
    node('report', 'railwise.report_export', '报告生成', 880),
    node('approval', 'human_approval', '人工审批', 1100),
    node('archive', 'railwise.archive', '成果归档', 1320)
  ],
  edges: [
    { id: 'e1', sourceNodeId: 'trigger', sourcePortId: 'output', targetNodeId: 'quality', targetPortId: 'input', branch: 'normal' },
    { id: 'e2', sourceNodeId: 'quality', sourcePortId: 'output', targetNodeId: 'analysis', targetPortId: 'input', branch: 'normal' },
    { id: 'e3', sourceNodeId: 'analysis', sourcePortId: 'output', targetNodeId: 'chart', targetPortId: 'input', branch: 'normal' },
    { id: 'e4', sourceNodeId: 'chart', sourcePortId: 'output', targetNodeId: 'report', targetPortId: 'input', branch: 'normal' },
    { id: 'e5', sourceNodeId: 'report', sourcePortId: 'file', targetNodeId: 'approval', targetPortId: 'file', branch: 'normal' },
    { id: 'e6', sourceNodeId: 'approval', sourcePortId: 'approved', targetNodeId: 'archive', targetPortId: 'input', branch: 'normal' }
  ], variables: { builtin: true, engineering: true }
}

/** Built-in approval-gated monitoring alert dispatch graph (alert_confirmation -> railwise.im_alert_notify). */
export const MONITORING_ALERT_DISPATCH_FLOW_TEMPLATE: Omit<FlowDefinitionV1, 'revision' | 'createdAt' | 'updatedAt'> = {
  schemaVersion: 1,
  id: 'builtin_monitoring_alert_dispatch',
  name: 'Monitoring alert approval & IM dispatch',
  description: 'Validate monitoring dataset, evaluate thresholds, pause for desktop human alert confirmation, and push approved alert to IM.',
  nodes: [
    node('trigger', 'manual_trigger', '数据导入', 0),
    node('quality', 'railwise.monitoring_data_first_check', '质量校核', 220),
    node('analysis', 'railwise.deformation_rate', '变形速率与预警分析', 440),
    node('confirm_alert', 'alert_confirmation', '桌面端人工告警审批', 660),
    node('notify_im', 'railwise.im_alert_notify', '审批后预警推送', 880)
  ],
  edges: [
    { id: 'ae1', sourceNodeId: 'trigger', sourcePortId: 'output', targetNodeId: 'quality', targetPortId: 'input', branch: 'normal' },
    { id: 'ae2', sourceNodeId: 'quality', sourcePortId: 'output', targetNodeId: 'analysis', targetPortId: 'input', branch: 'normal' },
    { id: 'ae3', sourceNodeId: 'analysis', sourcePortId: 'output', targetNodeId: 'confirm_alert', targetPortId: 'input', branch: 'normal' },
    { id: 'ae4', sourceNodeId: 'confirm_alert', sourcePortId: 'confirmed', targetNodeId: 'notify_im', targetPortId: 'input', branch: 'normal' }
  ],
  variables: { builtin: true, engineering: true, alertDispatch: true }
}

/** Built-in crossing express report flow (railwise.crossing_express_report -> alert_confirmation -> railwise.im_alert_notify). */
export const CROSSING_EXPRESS_FLOW_TEMPLATE: Omit<FlowDefinitionV1, 'revision' | 'createdAt' | 'updatedAt'> = {
  schemaVersion: 1,
  id: 'builtin_crossing_express_report',
  name: 'Crossing high-frequency express report & IM alert',
  description: 'Run deterministic 15min/2h/4h crossing express analysis (TPS + static leveling), pause for human alert confirmation, and push approved IM bulletin.',
  nodes: [
    node('trigger', 'manual_trigger', '穿越监测数据接入', 0),
    node('crossing_express', 'railwise.crossing_express_report', '穿越期高频联合快报核算', 240),
    node('confirm_alert', 'alert_confirmation', '桌面端人工快报与告警审批', 500),
    node('notify_im', 'railwise.im_alert_notify', '审批后快报/预警 IM 推送', 760)
  ],
  edges: [
    { id: 'ce1', sourceNodeId: 'trigger', sourcePortId: 'output', targetNodeId: 'crossing_express', targetPortId: 'input', branch: 'normal' },
    { id: 'ce2', sourceNodeId: 'crossing_express', sourcePortId: 'output', targetNodeId: 'confirm_alert', targetPortId: 'input', branch: 'normal' },
    { id: 'ce3', sourceNodeId: 'confirm_alert', sourcePortId: 'confirmed', targetNodeId: 'notify_im', targetPortId: 'input', branch: 'normal' }
  ],
  variables: { builtin: true, engineering: true, crossingExpress: true, alertDispatch: true }
}
