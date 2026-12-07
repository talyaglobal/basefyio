import { describe, expect, it } from 'vitest';
import { clientVectorSnippets } from '../client-vectors';

describe('clientVectorSnippets (#361)', () => {
  it('points at the vector routes of the entity, never a document field', () => {
    const { curl, sdk } = clientVectorSnippets({ apiUrl: 'https://api.example.com/', projectId: 'p1', entity: 'notes', dimensions: 3 });
    expect(curl).toContain('PUT "https://api.example.com/api/v1/projects/p1/data/notes/<record-id>/vector"');
    expect(curl).toContain('POST "https://api.example.com/api/v1/projects/p1/data/notes/vectors"');
    expect(curl).toContain('POST "https://api.example.com/api/v1/projects/p1/data/notes/search"');
    expect(curl).toContain('"vector": [1, 0, 0]');
    expect(sdk).toContain("items.setVector(doc.id, [1, 0, 0])");
    expect(sdk).toContain('items.search({ vector: [1, 0, 0], limit: 5 })');
    expect(curl + sdk).not.toContain('_vector');
  });

  it('does not print a 1536-number example', () => {
    const { curl } = clientVectorSnippets({ apiUrl: 'https://a', projectId: 'p', entity: 'e', dimensions: 1536 });
    expect(curl).toContain('(1536 numbers)');
  });
});
