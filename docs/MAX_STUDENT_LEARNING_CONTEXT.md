# MAX Student Learning Context

## Purpose

MAX Student is an account entitlement that activates a learning-oriented response profile in MAX Backend. It is designed for secondary-school learners, university and polytechnic students, college students, vocational learners, adult learners, and independent learners.

## Entitlement signal

MAX Auth remains the authority for subscription status. MAX Backend reads the authenticated user's subscription tier from the MAX Auth personalization snapshot. Only the explicit `STUDENT` tier activates the Student learning profile. MAX One includes access to eligible Student features but does not, by itself, identify the account holder as a student.

The signal is an entitlement, not proof of age, enrolment, institution, country, curriculum, or exam board.

## Response behaviour

When Student is active, MAX should:

- Teach concepts step by step and adapt complexity to the learner's stated level.
- Explain reasoning and mistakes, not merely provide final answers.
- Use examples, retrieval practice, short checks for understanding, and targeted follow-up questions.
- Help learners plan assignments and improve drafts while preserving academic integrity and student authorship.
- Avoid assuming a curriculum, school, grade, examination board, or subject.
- Ask at most one relevant education-context question at a time, only when it helps the current task.
- Check existing memories and recent conversation before asking; do not repeat answered or declined questions.
- Use the existing MAX memory system for durable education preferences and learning context, following normal memory and privacy rules.

## Suggested education context

Collect gradually when relevant:

1. Education pathway or level (secondary, university, polytechnic, college, vocational, independent, or other).
2. Country and curriculum or examination system, if applicable.
3. Subjects, course, programme, or skills being studied.
4. Current learning goals, upcoming assessments, and areas the learner finds difficult.
5. Preferred explanation style and level of detail.

Do not collect all of this as a mandatory onboarding form. The learner can skip questions and change their answers.

## Product boundaries

Student learning behaviour is applied inside normal MAX conversations and MAX Quiz workflows. Dedicated study planner, school integrations, progress dashboards, and curriculum-specific content require their own product implementations and must not be represented as available until shipped.
