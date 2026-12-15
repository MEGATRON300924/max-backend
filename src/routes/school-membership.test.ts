import { describe, expect, it } from 'vitest';
import { ApiError } from '../middleware/errors.js';
import { defaultSchoolMembershipForm, validateSchoolMembershipAnswers } from './school-membership.js';

describe('school self-service membership forms', () => {
  it('provides the approved default fields with the correct required settings', () => {
    const form = defaultSchoolMembershipForm();
    expect(form.fields.map(field => [field.key, field.required])).toEqual([
      ['fullName', true],
      ['schoolId', true],
      ['schoolEmail', false],
      ['matriculationNumber', false]
    ]);
  });

  it('accepts valid default application answers and omits blank optional values', () => {
    const answers = validateSchoolMembershipAnswers(defaultSchoolMembershipForm(), {
      fullName: 'Ada Lovelace',
      schoolId: 'STU-2048',
      schoolEmail: '',
      matriculationNumber: 'MAT-12'
    });
    expect(answers).toEqual({
      fullName: 'Ada Lovelace',
      schoolId: 'STU-2048',
      matriculationNumber: 'MAT-12'
    });
  });

  it('rejects missing required identifiers', () => {
    expect(() => validateSchoolMembershipAnswers(defaultSchoolMembershipForm(), {
      fullName: 'Ada Lovelace'
    })).toThrowError(expect.objectContaining({ code: 'MEMBERSHIP_FIELD_REQUIRED' }));
  });

  it('rejects unsupported fields rather than silently storing arbitrary data', () => {
    expect(() => validateSchoolMembershipAnswers(defaultSchoolMembershipForm(), {
      fullName: 'Ada Lovelace',
      schoolId: 'STU-2048',
      internalRole: 'ADMIN'
    })).toThrowError(expect.objectContaining({ code: 'UNKNOWN_MEMBERSHIP_FIELD' }));
  });

  it('validates custom email and select fields', () => {
    const form = {
      title: 'Application',
      fields: [
        { key: 'schoolEmail', label: 'School email', type: 'email' as const, required: true },
        { key: 'campus', label: 'Campus', type: 'select' as const, required: true, options: ['North', 'South'] }
      ]
    };
    expect(validateSchoolMembershipAnswers(form, { schoolEmail: 'student@example.edu', campus: 'North' }))
      .toEqual({ schoolEmail: 'student@example.edu', campus: 'North' });
    expect(() => validateSchoolMembershipAnswers(form, { schoolEmail: 'not-an-email', campus: 'North' }))
      .toThrowError(expect.objectContaining({ code: 'MEMBERSHIP_FIELD_INVALID' }));
    expect(() => validateSchoolMembershipAnswers(form, { schoolEmail: 'student@example.edu', campus: 'West' }))
      .toThrowError(expect.objectContaining({ code: 'MEMBERSHIP_FIELD_INVALID' }));
  });
});
