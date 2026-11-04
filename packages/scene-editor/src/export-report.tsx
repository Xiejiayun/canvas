import type { MeshExportReport } from '@societas/scene-core';

const number = (value: number): string => Number(value.toPrecision(7)).toString();
export function ExportReport({ report, close }: { report: MeshExportReport; close(): void }) {
  const unit = report.unit, size = report.bounds?.max.map((value, axis) => value - report.bounds!.min[axis]!);
  return <section className="export-report" role="region" aria-label="导出检查结果">
    <div className="precision-heading"><strong>{report.format.toUpperCase()} · {unit === 'mm' ? '毫米' : '米'} · {report.upAxis} 向上</strong><button onClick={close}>关闭导出检查</button></div>
    <p>{report.certifiedMeshes} 个实体通过检查，{report.triangles} 个三角面。{size && <>已检查实体尺寸（X / Y / Z）：{size.map(number).join(' × ')} {unit}。</>}</p>
    <details><summary>尺寸误差与检查范围</summary>
      <p>浮点量化最大顶点偏移：{number(report.maxVertexDisplacement)} {unit}；体积变化：{number(report.volumeDelta)} {unit}³。</p>
      <p>源曲线离散误差上限：{report.sourceApproximation.maxChordError === null ? '无完整解析上界' : `${number(report.sourceApproximation.maxChordError)} ${unit}`}；离散体积误差上限：{report.sourceApproximation.volumeErrorBound === null ? '无完整解析上界' : `${number(report.sourceApproximation.volumeErrorBound)} ${unit}³`}。</p>
      {report.uncertifiedNodes.length > 0 && <><p>以下对象仍包含在 GLB 中，未作闭合实体认证；上述尺寸和误差不包括这些对象：</p><ul>{report.uncertifiedNodes.map(node => <li key={node.nodeId}>{node.name}：{node.reason}</li>)}</ul></>}
      <p>{report.format === 'stl' ? 'STL 没有标准单位字段，请在切片器中按毫米导入。只包含网格，不包含材质和特征树。' : 'GLB 保留几何与支持的材质；独立物体可以相交，未证明整个场景可直接打印。'}</p>
      {report.format === 'glb' && <p>闭合与自交检查针对局部网格；各对象另核对变换、尺寸和量化误差，未保证渲染器的全部浮点变换误差。</p>}
      <p>这些数值描述离散网格与编码误差，不是制造或打印公差。</p>
    </details>
  </section>;
}
