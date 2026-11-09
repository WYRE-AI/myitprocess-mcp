/**
 * The 9 endpoints in the myITprocess public API spec
 * (https://reporting.live.myitprocess.com/docs/v1.yaml, OpenAPI 3.0.1), one
 * tool each, all GET and all read tier. The spec has no write endpoints.
 * Filter/sort field lists are the non-array properties of each response
 * entity in that spec; review changes against it line by line.
 */
import { endpointTool, type Endpoint } from './endpoint.js';
import type { ToolDef } from './types.js';

const client = (prefix = 'client') => [`${prefix}.id`, `${prefix}.name`];
const user = (prefix: string) => [`${prefix}.id`, `${prefix}.fullName`];

const ENDPOINTS: Endpoint[] = [
  {
    name: 'myitprocess_clients_list',
    description:
      'List the MSP\'s clients in myITprocess, both active and inactive, with created/deactivated dates, last review date, last assigned-member activity, and alignment score. Use it to find a client\'s ID and name before narrowing other tools with a client.id or client.name filter.',
    path: '/clients',
    fields: ['id', 'name', 'createdDate', 'isActive', 'deactivatedDate', 'lastReviewDate', 'lastAssignedMemberActivityDate', 'alignmentScore'],
  },
  {
    name: 'myitprocess_reviews_list',
    description:
      'List active alignment reviews with status (New, EngineerInProgress, EngineerComplete, VcioInProgress, Complete), assigned engineer and vCIO, client, and engineer/vCIO due and completion dates. Good for spotting reviews that are behind schedule.',
    path: '/reviews',
    fields: [
      'id', 'name', 'status', ...user('assignedEngineer'), ...user('assignedVCIO'), 'createdDate', 'lastUpdatedDate', ...client(),
      'engineerDueDate', 'engineerCompleteDate', 'vcioDueDate', 'vcioCompleteDate',
    ],
  },
  {
    name: 'myitprocess_reviews_overdue_categories_list',
    description:
      'List standards categories that are up for review or overdue, per client (category ID, name, full name). Useful when preparing a QBR or planning the next alignment review.',
    path: '/reviews/categories/overdue',
    fields: [...client(), 'id', 'name', 'fullName'],
  },
  {
    name: 'myitprocess_users_list',
    description: 'List active myITprocess users (the MSP\'s own staff): first and last name, role, and last login date.',
    path: '/users',
    fields: ['id', 'firstName', 'lastName', 'roleName', 'lastLoginDate'],
  },
  {
    name: 'myitprocess_initiatives_list',
    description:
      'List roadmap initiatives: title, description, client, archived flag, and the IDs of the recommendations grouped under each initiative.',
    path: '/initiatives',
    fields: ['id', ...client(), 'title', 'description', 'isArchived'],
  },
  {
    name: 'myitprocess_findings_list',
    description:
      'List assessment findings: the review question (label and text), the review it came from, vCIO answer type, finding type (Legacy, AssignedToRecommendation, UnassignedReviewFinding), linked recommendation ID, and archived flag. Findings can describe security gaps at the MSP\'s clients.',
    path: '/findings',
    fields: ['id', 'question.label', 'question.text', 'review.id', 'review.name', 'vcioAnswerType', 'isArchived', 'recommendationId', 'findingType'],
  },
  {
    name: 'myitprocess_meetings_list',
    description:
      'List client meetings such as QBRs and strategy meetings: status (Upcoming, InProgress, Past, Cancelled), title, purpose, start/end dates, location, summary, client, creator, and the recommendation IDs on the agenda.',
    path: '/meetings',
    fields: ['id', 'status', 'title', 'purpose', 'startDate', 'endDate', 'location', 'summaryDescription', ...client(), ...user('createdBy')],
  },
  {
    name: 'myitprocess_recommendations_list',
    description:
      'List roadmap recommendations: name, description, client, initiative, budget and budget month, hours, type (Project, TimeMaterial, Maintenance, Strategic, BusinessGoal), responsible party (Us, You, ThirdParty), status (NotDiscussed, Accepted, Rejected, OnHold, InProgress, Completed), priority (NoPriority, Low, Medium, High), feedback history, and linked finding IDs.',
    path: '/recommendations',
    fields: [
      'id', 'parentId', ...client(), 'initiative.id', 'name', 'description', 'budget', 'budgetMonth', 'hours', 'type',
      'responsibleParty', 'status', 'priority', 'isArchived',
    ],
  },
  {
    name: 'myitprocess_recommendations_configurations_list',
    description:
      'List the IT Glue configurations (devices and assets) attached to one recommendation: name, status, type, location, and expiration date.',
    path: '/recommendations/{recommendation_id}/configurations',
    pathParam: { name: 'recommendation_id', description: 'Recommendation ID (an integer), e.g. from myitprocess_recommendations_list.' },
    fields: ['id', 'name', 'status', 'type', 'location', 'expirationDate'],
  },
];

export const CATALOG_TOOLS: readonly ToolDef[] = ENDPOINTS.map(endpointTool);
