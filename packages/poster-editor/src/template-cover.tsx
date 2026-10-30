import React, { useMemo } from 'react';
import { instantiateTemplate, type POSTER_TEMPLATES } from '@societas/poster-core';
import { PagePreview } from './page-preview.js';
/** Covers use the same scene, photographs and deterministic text renderer as export. */
export function TemplateCover({template, width, retryKey}: {template: typeof POSTER_TEMPLATES[number]; width: number; retryKey?: boolean}) {
  const scene = useMemo(() => instantiateTemplate(template.id, 4), [template.id]);
  return <PagePreview scene={scene} templateId={template.id} width={width} retryKey={retryKey}/>;
}
