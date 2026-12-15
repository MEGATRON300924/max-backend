import { describe, expect, it } from 'vitest';
import { defaultSchoolMembershipForm, parseSchoolRosterCsv, validateSchoolMembershipAnswers } from './school-membership.js';

function expectErrorCode(callback: () => unknown, code: string) {
  try {
    callback();
    throw new Error('Expected validation to fail');
  } catch (error) {
    expect(error).toMatchObject({ code });
  }
}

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
    expectErrorCode(() => validateSchoolMembershipAnswers(defaultSchoolMembershipForm(), {
      fullName: 'Ada Lovelace'
    }), 'MEMBERSHIP_FIELD_REQUIRED');
  });

  it('rejects unsupported fields rather than silently storing arbitrary data', () => {
    expectErrorCode(() => validateSchoolMembershipAnswers(defaultSchoolMembershipForm(), {
      fullName: 'Ada Lovelace',
      schoolId: 'STU-2048',
      internalRole: 'ADMIN'
    }), 'UNKNOWN_MEMBERSHIP_FIELD');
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
    expectErrorCode(() => validateSchoolMembershipAnswers(form, { schoolEmail: 'not-an-email', campus: 'North' }), 'MEMBERSHIP_FIELD_INVALID');
    expectErrorCode(() => validateSchoolMembershipAnswers(form, { schoolEmail: 'student@example.edu', campus: 'West' }), 'MEMBERSHIP_FIELD_INVALID');
  });
});


describe('school CSV roster parsing', () => {
  it('parses quoted commas and escaped quotes while preserving headers', () => {
    const parsed = parseSchoolRosterCsv('Full Name,School ID,School Email\\r\\n"Doe, Jane",STU-1,jane@example.edu\\r\\n"Sam ""Ace"" Lee",STU-2,');
    expect(parsed.headers).toEqual(['Full Name', 'School ID', 'School Email']);
    expect(parsed.rows).toEqual([
      ['Doe, Jane', 'STU-1', 'jane@example.edu'],
      ['Sam "Ace" Lee', 'STU-2', '']
    ]);
  });

  it('rejects unclosed quoted fields and duplicate headers', () => {
    expectErrorCode(() => parseSchoolRosterCsv('Name,ID\\n"Jane,STU-1'), 'ROSTER_CSV_INVALID');
    expectErrorCode(() => parseSchoolRosterCsv('Name,Name\\nJane,Doe'), 'ROSTER_HEADERS_INVALID');
  });
});
