import '@adonisjs/core/types/http'

type ParamValue = string | number | bigint | boolean

export type ScannedRoutes = {
  ALL: {
    'health.show': { paramsTuple?: []; params?: {} }
    'auth.login': { paramsTuple?: []; params?: {} }
    'account.forgot_password': { paramsTuple?: []; params?: {} }
    'account.reset_password': { paramsTuple?: []; params?: {} }
    'invitation.accept': { paramsTuple?: []; params?: {} }
    'auth.me': { paramsTuple?: []; params?: {} }
    'auth.logout': { paramsTuple?: []; params?: {} }
    'account.sessions': { paramsTuple?: []; params?: {} }
    'account.revoke_session': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'roles.permissions': { paramsTuple?: []; params?: {} }
    'context.show': { paramsTuple?: []; params?: {} }
    'roles.mine': { paramsTuple?: []; params?: {} }
    'roles.index': { paramsTuple?: []; params?: {} }
    'roles.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'roles.store': { paramsTuple?: []; params?: {} }
    'roles.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'roles.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'members.index': { paramsTuple?: []; params?: {} }
    'members.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'members.invite': { paramsTuple?: []; params?: {} }
    'members.resend_invitation': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'members.revoke_invitation': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'members.suspend': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'members.reactivate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'members.assign_role': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'members.unassign_role': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'assignmentId': ParamValue} }
    'organization.index': { paramsTuple: [ParamValue]; params: {'kind': ParamValue} }
    'organization.tree': { paramsTuple: [ParamValue]; params: {'kind': ParamValue} }
    'organization.show': { paramsTuple: [ParamValue,ParamValue]; params: {'kind': ParamValue,'id': ParamValue} }
    'organization.dependents': { paramsTuple: [ParamValue,ParamValue]; params: {'kind': ParamValue,'id': ParamValue} }
    'organization.store': { paramsTuple: [ParamValue]; params: {'kind': ParamValue} }
    'organization.update': { paramsTuple: [ParamValue,ParamValue]; params: {'kind': ParamValue,'id': ParamValue} }
    'tenant_subscription.show': { paramsTuple?: []; params?: {} }
    'settings.profile': { paramsTuple?: []; params?: {} }
    'settings.settings': { paramsTuple?: []; params?: {} }
    'exchange_rates.index': { paramsTuple?: []; params?: {} }
    'settings.lookup_rate': { paramsTuple?: []; params?: {} }
    'exchange_rates.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'document_series.index': { paramsTuple?: []; params?: {} }
    'document_series.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.preview_series': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendars.index': { paramsTuple?: []; params?: {} }
    'calendars.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.working_days': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.update_profile': { paramsTuple?: []; params?: {} }
    'settings.update_settings': { paramsTuple?: []; params?: {} }
    'exchange_rates.store': { paramsTuple?: []; params?: {} }
    'exchange_rates.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'document_series.store': { paramsTuple?: []; params?: {} }
    'document_series.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendars.store': { paramsTuple?: []; params?: {} }
    'calendars.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.add_holiday': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.remove_holiday': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'holidayId': ParamValue} }
    'bank_accounts.index': { paramsTuple?: []; params?: {} }
    'bank_accounts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'bank_accounts.store': { paramsTuple?: []; params?: {} }
    'bank_accounts.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.charts.index': { paramsTuple?: []; params?: {} }
    'accounting.charts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.accounts.index': { paramsTuple?: []; params?: {} }
    'accounting.accounts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.fiscal_years.index': { paramsTuple?: []; params?: {} }
    'accounting.fiscal_years.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.journals.index': { paramsTuple?: []; params?: {} }
    'accounting.journals.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.entries': { paramsTuple?: []; params?: {} }
    'accounting.entry': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.rules': { paramsTuple?: []; params?: {} }
    'accounting.rule': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.events': { paramsTuple?: []; params?: {} }
    'accounting.event': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.simulate': { paramsTuple?: []; params?: {} }
    'accounting.charts.store': { paramsTuple?: []; params?: {} }
    'accounting.charts.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.accounts.store': { paramsTuple?: []; params?: {} }
    'accounting.accounts.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.fiscal_years.store': { paramsTuple?: []; params?: {} }
    'accounting.fiscal_years.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.journals.store': { paramsTuple?: []; params?: {} }
    'accounting.journals.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.create_rule': { paramsTuple?: []; params?: {} }
    'accounting.update_rule': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.dimensions': { paramsTuple?: []; params?: {} }
    'accounting.dimension': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.keys': { paramsTuple?: []; params?: {} }
    'accounting.key': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.allocations': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.create_dimension': { paramsTuple?: []; params?: {} }
    'accounting.update_dimension': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.create_value': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.update_value': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'valueId': ParamValue} }
    'accounting.create_key': { paramsTuple?: []; params?: {} }
    'accounting.update_key': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.set_allocations': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'lineNo': ParamValue} }
    'accounting.analytic_report': { paramsTuple?: []; params?: {} }
    'accounting.trial_balance': { paramsTuple?: []; params?: {} }
    'accounting.ledger': { paramsTuple?: []; params?: {} }
    'accounting.validate_opening': { paramsTuple?: []; params?: {} }
    'accounting.import_opening': { paramsTuple?: []; params?: {} }
    'accounting.submit_event': { paramsTuple?: []; params?: {} }
    'accounting.retry_event': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'closing.close_period': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.reopen_period': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.create_entry': { paramsTuple?: []; params?: {} }
    'accounting.update_entry': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.delete_entry': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.post': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.reverse': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'closing.checklist': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'closing.year_status': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'closing.add_task': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'closing.copy_tasks': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'closing.update_task': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'closing.delete_task': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'closing.close_year': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'closing.reopen_year': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'statements.templates': { paramsTuple?: []; params?: {} }
    'statements.template': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'statements.create_template': { paramsTuple?: []; params?: {} }
    'statements.update_template': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'statements.delete_template': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'statements.publish_template': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'statements.new_version': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'statements.generate': { paramsTuple?: []; params?: {} }
    'statements.notes': { paramsTuple?: []; params?: {} }
    'statements.create_note': { paramsTuple?: []; params?: {} }
    'statements.update_note': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'statements.delete_note': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'adjustments.schedules': { paramsTuple?: []; params?: {} }
    'adjustments.schedule': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'adjustments.provisions': { paramsTuple?: []; params?: {} }
    'adjustments.provision': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'adjustments.revaluations': { paramsTuple?: []; params?: {} }
    'adjustments.reconciliations': { paramsTuple?: []; params?: {} }
    'adjustments.open_items': { paramsTuple?: []; params?: {} }
    'adjustments.create_schedule': { paramsTuple?: []; params?: {} }
    'adjustments.update_schedule': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'adjustments.preview_schedules': { paramsTuple?: []; params?: {} }
    'adjustments.generate_schedules': { paramsTuple?: []; params?: {} }
    'adjustments.create_provision': { paramsTuple?: []; params?: {} }
    'adjustments.update_provision': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'adjustments.move_provision': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'adjustments.preview_revaluation': { paramsTuple?: []; params?: {} }
    'adjustments.revalue': { paramsTuple?: []; params?: {} }
    'adjustments.reconcile': { paramsTuple?: []; params?: {} }
    'adjustments.undo_reconciliation': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fixed_assets.classes': { paramsTuple?: []; params?: {} }
    'fixed_assets.show_class': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fixed_assets.index': { paramsTuple?: []; params?: {} }
    'fixed_assets.preview': { paramsTuple?: []; params?: {} }
    'fixed_assets.map': { paramsTuple?: []; params?: {} }
    'fixed_assets.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fixed_assets.create_class': { paramsTuple?: []; params?: {} }
    'fixed_assets.update_class': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fixed_assets.store': { paramsTuple?: []; params?: {} }
    'fixed_assets.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fixed_assets.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fixed_assets.transfer': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fixed_assets.acquire': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fixed_assets.dispose': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fixed_assets.reverse_acquisition': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fixed_assets.reverse_disposal': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fixed_assets.run': { paramsTuple?: []; params?: {} }
    'fixed_assets.undo': { paramsTuple?: []; params?: {} }
    'audit.index': { paramsTuple?: []; params?: {} }
    'notifications.index': { paramsTuple?: []; params?: {} }
    'notifications.read_all': { paramsTuple?: []; params?: {} }
    'notifications.read': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'tasks.index': { paramsTuple?: []; params?: {} }
    'preferences.show': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'preferences.update': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'dashboard.summary': { paramsTuple?: []; params?: {} }
    'dashboard.search': { paramsTuple?: []; params?: {} }
    'approvals.workflows': { paramsTuple?: []; params?: {} }
    'approvals.create_workflow': { paramsTuple?: []; params?: {} }
    'approvals.workflow': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'approvals.update_workflow': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'approvals.delete_workflow': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'approvals.publish_workflow': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'approvals.retire_workflow': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'approvals.active_workflows': { paramsTuple?: []; params?: {} }
    'approvals.submit': { paramsTuple?: []; params?: {} }
    'approvals.requests': { paramsTuple?: []; params?: {} }
    'approvals.request': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'approvals.decide': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'approvals.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'approvals.delegations': { paramsTuple?: []; params?: {} }
    'approvals.create_delegation': { paramsTuple?: []; params?: {} }
    'approvals.revoke_delegation': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'employees.index': { paramsTuple?: []; params?: {} }
    'employees.store': { paramsTuple?: []; params?: {} }
    'employees.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'employees.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'employees.set_status': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'leave.types': { paramsTuple?: []; params?: {} }
    'leave.create_type': { paramsTuple?: []; params?: {} }
    'leave.update_type': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'leave.policies': { paramsTuple?: []; params?: {} }
    'leave.create_policy': { paramsTuple?: []; params?: {} }
    'leave.policy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'leave.update_policy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'leave.publish_policy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'leave.accrue': { paramsTuple?: []; params?: {} }
    'leave.mine': { paramsTuple?: []; params?: {} }
    'leave.summary': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'leave.adjust': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'leave.requests': { paramsTuple?: []; params?: {} }
    'leave.create_request': { paramsTuple?: []; params?: {} }
    'leave.preview': { paramsTuple?: []; params?: {} }
    'leave.request': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'leave.decide': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'leave.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'compensation.components': { paramsTuple?: []; params?: {} }
    'compensation.create_component': { paramsTuple?: []; params?: {} }
    'compensation.component': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'compensation.update_component': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'compensation.add_incidence': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'compensation.summary': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'compensation.create_proposal': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'compensation.proposals': { paramsTuple?: []; params?: {} }
    'compensation.proposal': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'compensation.update_proposal': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'compensation.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'compensation.decide': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'compensation.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.for_employee': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.store': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.index': { paramsTuple?: []; params?: {} }
    'loans.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.decide': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.pay': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'installmentId': ParamValue} }
    'payroll.rule_sets': { paramsTuple?: []; params?: {} }
    'payroll.create_rule_set': { paramsTuple?: []; params?: {} }
    'payroll.rule_set': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.update_rule_set': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.publish_rule_set': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.verify_rule_set': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.simulate_rule_set': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.confirm_rule_set': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.delete_rule_set': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.periods': { paramsTuple?: []; params?: {} }
    'payroll.index': { paramsTuple?: []; params?: {} }
    'payroll.store': { paramsTuple?: []; params?: {} }
    'payroll.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.result': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'resultId': ParamValue} }
    'payroll.set_input': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.set_excluded': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.calculate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.decide': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.close': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.payments': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.pay': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.account': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.my_payslips': { paramsTuple?: []; params?: {} }
    'payroll.payslip': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.create_competency': { paramsTuple?: []; params?: {} }
    'training.update_competency': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.create_course': { paramsTuple?: []; params?: {} }
    'training.update_course': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.competencies': { paramsTuple?: []; params?: {} }
    'training.courses': { paramsTuple?: []; params?: {} }
    'training.sessions': { paramsTuple?: []; params?: {} }
    'training.create_session': { paramsTuple?: []; params?: {} }
    'training.session': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.enroll': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.complete': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.cancel_session': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.result': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.costs': { paramsTuple?: []; params?: {} }
    'training.employee_training': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.assess': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.add_certificate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.cases': { paramsTuple?: []; params?: {} }
    'training.case': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.open_case': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.case_event': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.review_case': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.close_case': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'portal.me': { paramsTuple?: []; params?: {} }
    'portal.update_me': { paramsTuple?: []; params?: {} }
    'portal.team': { paramsTuple?: []; params?: {} }
    'portal.headcount': { paramsTuple?: []; params?: {} }
    'portal.turnover': { paramsTuple?: []; params?: {} }
    'portal.leave': { paramsTuple?: []; params?: {} }
    'portal.payroll': { paramsTuple?: []; params?: {} }
    'terminations.index': { paramsTuple?: []; params?: {} }
    'terminations.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'terminations.store': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'terminations.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'terminations.add_line': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'terminations.update_line': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'lineId': ParamValue} }
    'terminations.remove_line': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'lineId': ParamValue} }
    'terminations.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'terminations.decide': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'terminations.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'terminations.settlement': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'terminations.complete': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'terminations.add_task': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'terminations.set_task': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'career.contracts': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'career.create_contract': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'career.assignments': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'career.move': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'career.contract': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'career.update_contract': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'career.activate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'career.suspend': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'career.resume': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'career.terminate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'career.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'career.amend': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.onboarding': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.create_onboarding_task': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.update_onboarding_task': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.settings': { paramsTuple?: []; params?: {} }
    'recruitment.update_settings': { paramsTuple?: []; params?: {} }
    'recruitment.requisitions': { paramsTuple?: []; params?: {} }
    'recruitment.create_requisition': { paramsTuple?: []; params?: {} }
    'recruitment.requisition': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.update_requisition': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.submit_requisition': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.decide_requisition': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.close_requisition': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.cancel_requisition': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.candidates': { paramsTuple?: []; params?: {} }
    'recruitment.create_candidate': { paramsTuple?: []; params?: {} }
    'recruitment.candidate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.update_candidate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.applications': { paramsTuple?: []; params?: {} }
    'recruitment.create_application': { paramsTuple?: []; params?: {} }
    'recruitment.application': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.change_stage': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.schedule_interview': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.evaluate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.create_offer': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.my_interviews': { paramsTuple?: []; params?: {} }
    'recruitment.update_interview': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.update_offer': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.submit_offer': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.decide_offer': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.respond_offer': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.cancel_offer': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.hire': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'catalog.index': { paramsTuple?: []; params?: {} }
    'catalog.lookup': { paramsTuple?: []; params?: {} }
    'catalog.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'catalog.store': { paramsTuple?: []; params?: {} }
    'catalog.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'catalog.store_variant': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'catalog.update_variant': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'catalog.settings_list': { paramsTuple: [ParamValue]; params: {'kind': ParamValue} }
    'catalog.settings_create': { paramsTuple: [ParamValue]; params: {'kind': ParamValue} }
    'catalog.settings_update': { paramsTuple: [ParamValue,ParamValue]; params: {'kind': ParamValue,'id': ParamValue} }
    'warehouses.index': { paramsTuple?: []; params?: {} }
    'warehouses.candidates': { paramsTuple?: []; params?: {} }
    'warehouses.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'warehouses.store': { paramsTuple?: []; params?: {} }
    'warehouses.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'warehouses.add_locations': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'warehouses.update_location': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'warehouses.set_access': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'stock.balances': { paramsTuple?: []; params?: {} }
    'stock.movements': { paramsTuple?: []; params?: {} }
    'stock.posting': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'stock.reconciliation': { paramsTuple?: []; params?: {} }
    'stock.change_status': { paramsTuple?: []; params?: {} }
    'stock_documents.index': { paramsTuple?: []; params?: {} }
    'stock_documents.store': { paramsTuple?: []; params?: {} }
    'stock_documents.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'stock_documents.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'stock_documents.check': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'stock_documents.reopen': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'stock_documents.confirm': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'stock_documents.close': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'stock_documents.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'stock_documents.reverse': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.index': { paramsTuple?: []; params?: {} }
    'transfers.store': { paramsTuple?: []; params?: {} }
    'transfers.destinations': { paramsTuple?: []; params?: {} }
    'transfers.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.accept': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.pick': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.dispatch': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.receive': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.close': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'requisitions.index': { paramsTuple?: []; params?: {} }
    'requisitions.options': { paramsTuple?: []; params?: {} }
    'requisitions.store': { paramsTuple?: []; params?: {} }
    'requisitions.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'requisitions.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'requisitions.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'requisitions.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'requisitions.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'requisitions.pick': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'requisitions.issue': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'requisitions.release': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'requisitions.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'requisitions.reservations': { paramsTuple?: []; params?: {} }
    'counts.index': { paramsTuple?: []; params?: {} }
    'counts.options': { paramsTuple?: []; params?: {} }
    'counts.store': { paramsTuple?: []; params?: {} }
    'counts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'counts.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'counts.start': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'counts.count': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'counts.add_line': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'counts.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'counts.justify': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'counts.recount': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'counts.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'counts.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'lots.index': { paramsTuple?: []; params?: {} }
    'lots.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'lots.block': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'lots.unblock': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'lots.recall': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'lots.serials': { paramsTuple?: []; params?: {} }
    'lots.serial': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'valuation.index': { paramsTuple?: []; params?: {} }
    'valuation.product': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'valuation.adjust': { paramsTuple?: []; params?: {} }
    'valuation.reconciliation': { paramsTuple?: []; params?: {} }
    'valuation.accounts': { paramsTuple?: []; params?: {} }
    'valuation.set_accounts': { paramsTuple?: []; params?: {} }
    'integrations.index': { paramsTuple?: []; params?: {} }
    'integrations.order': { paramsTuple?: []; params?: {} }
    'integrations.post': { paramsTuple: [ParamValue]; params: {'kind': ParamValue} }
    'integrations.accounting_events': { paramsTuple?: []; params?: {} }
    'integrations.retry': { paramsTuple?: []; params?: {} }
    'inventory_reports.alerts': { paramsTuple?: []; params?: {} }
    'inventory_reports.replenishment': { paramsTuple?: []; params?: {} }
    'inventory_reports.expiry': { paramsTuple?: []; params?: {} }
    'inventory_reports.turnover': { paramsTuple?: []; params?: {} }
    'inventory_reports.movements': { paramsTuple?: []; params?: {} }
    'inventory_reports.losses': { paramsTuple?: []; params?: {} }
    'inventory_reports.consumption': { paramsTuple?: []; params?: {} }
    'inventory_reports.valued': { paramsTuple?: []; params?: {} }
    'suppliers.index': { paramsTuple?: []; params?: {} }
    'suppliers.lookup': { paramsTuple?: []; params?: {} }
    'suppliers.store': { paramsTuple?: []; params?: {} }
    'suppliers.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'suppliers.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'suppliers.add_contact': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'suppliers.update_contact': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'contactId': ParamValue} }
    'suppliers.add_bank_account': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'suppliers.bank_account_action': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'action': ParamValue} }
    'suppliers.add_document': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'suppliers.deactivate_document': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'suppliers.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'suppliers.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'suppliers.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'suppliers.suspend': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_requisitions.index': { paramsTuple?: []; params?: {} }
    'purchase_requisitions.options': { paramsTuple?: []; params?: {} }
    'purchase_requisitions.demand': { paramsTuple?: []; params?: {} }
    'purchase_requisitions.store': { paramsTuple?: []; params?: {} }
    'purchase_requisitions.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_requisitions.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_requisitions.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_requisitions.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_requisitions.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_requisitions.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_requisitions.close': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_requisitions.copy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.index': { paramsTuple?: []; params?: {} }
    'rfqs.options': { paramsTuple?: []; params?: {} }
    'rfqs.store': { paramsTuple?: []; params?: {} }
    'rfqs.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.invite': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.issue': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.amend': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.quote': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.open': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.compare': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.create_award': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.award': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.update_award': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.submit_award': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.approve_award': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.reject_award': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.cancel_award': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.uninvite': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.decline': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.withdraw': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_orders.index': { paramsTuple?: []; params?: {} }
    'purchase_orders.options': { paramsTuple?: []; params?: {} }
    'purchase_orders.store': { paramsTuple?: []; params?: {} }
    'purchase_orders.from_award': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_orders.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_orders.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_orders.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_orders.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_orders.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_orders.issue': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_orders.revise': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_orders.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_orders.close': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'contracts.index': { paramsTuple?: []; params?: {} }
    'contracts.options': { paramsTuple?: []; params?: {} }
    'contracts.store': { paramsTuple?: []; params?: {} }
    'contracts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'contracts.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'contracts.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'contracts.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'contracts.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'contracts.propose': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'contracts.transition': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'action': ParamValue} }
    'contracts.amendment': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'action': ParamValue} }
    'receipts.index': { paramsTuple?: []; params?: {} }
    'receipts.expected': { paramsTuple?: []; params?: {} }
    'receipts.order': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'receipts.store': { paramsTuple?: []; params?: {} }
    'receipts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'receipts.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'receipts.confirm': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'receipts.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'receipts.reverse': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invoices.index': { paramsTuple?: []; params?: {} }
    'invoices.order': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invoices.store': { paramsTuple?: []; params?: {} }
    'invoices.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invoices.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invoices.validate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invoices.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invoices.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invoices.refuse': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invoices.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'returns.index': { paramsTuple?: []; params?: {} }
    'returns.receipt': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'returns.store': { paramsTuple?: []; params?: {} }
    'returns.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'returns.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'returns.confirm': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'returns.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'credit_notes.index': { paramsTuple?: []; params?: {} }
    'credit_notes.invoice': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'credit_notes.store': { paramsTuple?: []; params?: {} }
    'credit_notes.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'credit_notes.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'credit_notes.validate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'credit_notes.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'procurement_finance.budgets': { paramsTuple?: []; params?: {} }
    'procurement_finance.budget_options': { paramsTuple?: []; params?: {} }
    'procurement_finance.create_budget': { paramsTuple?: []; params?: {} }
    'procurement_finance.budget': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'procurement_finance.update_budget': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'procurement_finance.payables': { paramsTuple?: []; params?: {} }
    'procurement_finance.payable': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'procurement_finance.pay': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'procurement_finance.retry': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'evaluations.weights': { paramsTuple?: []; params?: {} }
    'evaluations.set_weights': { paramsTuple?: []; params?: {} }
    'evaluations.ranking': { paramsTuple?: []; params?: {} }
    'evaluations.supplier': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'evaluations.publish': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'evaluations.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invoices.tolerances': { paramsTuple?: []; params?: {} }
    'invoices.set_tolerances': { paramsTuple?: []; params?: {} }
    'purchase_requisitions.levels': { paramsTuple?: []; params?: {} }
    'purchase_requisitions.create_level': { paramsTuple?: []; params?: {} }
    'purchase_requisitions.update_level': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'suppliers.settings_index': { paramsTuple: [ParamValue]; params: {'kind': ParamValue} }
    'suppliers.settings_store': { paramsTuple: [ParamValue]; params: {'kind': ParamValue} }
    'suppliers.settings_update': { paramsTuple: [ParamValue,ParamValue]; params: {'kind': ParamValue,'id': ParamValue} }
    'customers.index': { paramsTuple?: []; params?: {} }
    'customers.lookup': { paramsTuple?: []; params?: {} }
    'customers.store': { paramsTuple?: []; params?: {} }
    'customers.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'customers.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'customers.credit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'customers.status': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'customers.add_address': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'customers.update_address': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'addressId': ParamValue} }
    'customers.add_contact': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'customers.update_contact': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'contactId': ParamValue} }
    'customers.current_version': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'customers.segments': { paramsTuple?: []; params?: {} }
    'customers.create_segment': { paramsTuple?: []; params?: {} }
    'customers.update_segment': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.lists': { paramsTuple?: []; params?: {} }
    'pricing.create_list': { paramsTuple?: []; params?: {} }
    'pricing.show_list': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.update_list': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.add_line': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.update_line': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'lineId': ParamValue} }
    'pricing.remove_line': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'lineId': ParamValue} }
    'pricing.copy_list': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.submit_list': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.approve_list': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.reject_list': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.deactivate_list': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.rules': { paramsTuple?: []; params?: {} }
    'pricing.create_rule': { paramsTuple?: []; params?: {} }
    'pricing.show_rule': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.update_rule': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.submit_rule': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.approve_rule': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.reject_rule': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.deactivate_rule': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.limits': { paramsTuple?: []; params?: {} }
    'pricing.set_limit': { paramsTuple?: []; params?: {} }
    'pricing.remove_limit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.resolve': { paramsTuple?: []; params?: {} }
    'pricing.options': { paramsTuple?: []; params?: {} }
    'fiscal.codes': { paramsTuple?: []; params?: {} }
    'fiscal.create_code': { paramsTuple?: []; params?: {} }
    'fiscal.code': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.update_code': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.add_rate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.update_rate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.delete_rate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.confirm_rate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.retire_rate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.exemptions': { paramsTuple?: []; params?: {} }
    'fiscal.create_exemption': { paramsTuple?: []; params?: {} }
    'fiscal.update_exemption': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.confirm_exemption': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.retire_exemption': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.settings': { paramsTuple?: []; params?: {} }
    'fiscal.set_rounding': { paramsTuple: [ParamValue]; params: {'legalEntityId': ParamValue} }
    'fiscal.series': { paramsTuple?: []; params?: {} }
    'fiscal.create_series': { paramsTuple?: []; params?: {} }
    'fiscal.series_numbers': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.update_series': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.activate_series': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.close_series': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.simulate': { paramsTuple?: []; params?: {} }
    'fiscal_integration.settings': { paramsTuple?: []; params?: {} }
    'fiscal_integration.update_settings': { paramsTuple: [ParamValue]; params: {'legalEntityId': ParamValue} }
    'fiscal_integration.contingency': { paramsTuple: [ParamValue]; params: {'legalEntityId': ParamValue} }
    'fiscal_integration.index': { paramsTuple?: []; params?: {} }
    'fiscal_integration.process_queue': { paramsTuple?: []; params?: {} }
    'fiscal_integration.for_document': { paramsTuple: [ParamValue,ParamValue]; params: {'type': ParamValue,'documentId': ParamValue} }
    'fiscal_integration.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal_integration.process_one': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal_integration.requeue': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_invoices.index': { paramsTuple?: []; params?: {} }
    'sales_invoices.options': { paramsTuple?: []; params?: {} }
    'sales_invoices.search_customers': { paramsTuple?: []; params?: {} }
    'sales_invoices.search_products': { paramsTuple?: []; params?: {} }
    'sales_invoices.order_draft': { paramsTuple: [ParamValue]; params: {'orderId': ParamValue} }
    'sales_invoices.store': { paramsTuple?: []; params?: {} }
    'sales_invoices.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_invoices.pdf': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_invoices.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_invoices.issue': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_invoices.discard': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_receipts.index': { paramsTuple?: []; params?: {} }
    'sales_receipts.options': { paramsTuple?: []; params?: {} }
    'sales_receipts.search_customers': { paramsTuple?: []; params?: {} }
    'sales_receipts.open_items': { paramsTuple: [ParamValue,ParamValue]; params: {'legalEntityId': ParamValue,'customerId': ParamValue} }
    'sales_receipts.store': { paramsTuple?: []; params?: {} }
    'sales_receipts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_receipts.pdf': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_receipts.confirm': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_receipts.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_receipts.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_receipts.apply_advance': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_receipts.refund_advance': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_integration.index': { paramsTuple?: []; params?: {} }
    'sales_integration.retry_failed': { paramsTuple?: []; params?: {} }
    'sales_integration.retry': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_integration.for_document': { paramsTuple: [ParamValue]; params: {'documentId': ParamValue} }
    'sales_integration.settlements': { paramsTuple?: []; params?: {} }
    'sales_reports.options': { paramsTuple?: []; params?: {} }
    'sales_reports.show': { paramsTuple: [ParamValue]; params: {'kind': ParamValue} }
    'recurring.index': { paramsTuple?: []; params?: {} }
    'recurring.options': { paramsTuple?: []; params?: {} }
    'recurring.search_customers': { paramsTuple?: []; params?: {} }
    'recurring.search_products': { paramsTuple?: []; params?: {} }
    'recurring.generate_all': { paramsTuple?: []; params?: {} }
    'recurring.store': { paramsTuple?: []; params?: {} }
    'recurring.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recurring.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recurring.add_version': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recurring.activate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recurring.suspend': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recurring.resume': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recurring.end': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recurring.generate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recurring.update_version': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recurring.approve_version': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recurring.discard_version': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'collections.index': { paramsTuple?: []; params?: {} }
    'collections.show': { paramsTuple: [ParamValue]; params: {'customerId': ParamValue} }
    'collections.store_promise': { paramsTuple: [ParamValue]; params: {'customerId': ParamValue} }
    'collections.store_activity': { paramsTuple: [ParamValue]; params: {'customerId': ParamValue} }
    'collections.cancel_promise': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_notes.index': { paramsTuple?: []; params?: {} }
    'sales_notes.options': { paramsTuple?: []; params?: {} }
    'sales_notes.search_invoices': { paramsTuple?: []; params?: {} }
    'sales_notes.eligible': { paramsTuple: [ParamValue]; params: {'invoiceId': ParamValue} }
    'sales_notes.store': { paramsTuple?: []; params?: {} }
    'sales_notes.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_notes.pdf': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_notes.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_notes.issue': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_notes.discard': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_notes.apply_credit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_notes.store_refund': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_notes.confirm_refund': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_notes.reject_refund': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_notes.cancel_refund': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'orders.index': { paramsTuple?: []; params?: {} }
    'orders.options': { paramsTuple?: []; params?: {} }
    'orders.addresses': { paramsTuple: [ParamValue]; params: {'customerId': ParamValue} }
    'orders.search_customers': { paramsTuple?: []; params?: {} }
    'orders.search_products': { paramsTuple?: []; params?: {} }
    'orders.store': { paramsTuple?: []; params?: {} }
    'orders.from_quote': { paramsTuple?: []; params?: {} }
    'orders.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'orders.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'orders.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'orders.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'orders.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'orders.reserve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'orders.release': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'orders.deliver': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'orders.return_goods': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'orders.close': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'orders.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'quotes.index': { paramsTuple?: []; params?: {} }
    'quotes.options': { paramsTuple?: []; params?: {} }
    'quotes.search_customers': { paramsTuple?: []; params?: {} }
    'quotes.search_products': { paramsTuple?: []; params?: {} }
    'quotes.store': { paramsTuple?: []; params?: {} }
    'quotes.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'quotes.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'quotes.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'quotes.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'quotes.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'quotes.send': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'quotes.accept': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'quotes.decline': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'quotes.revise': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'quotes.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.search_customers': { paramsTuple?: []; params?: {} }
    'pricing.search_products': { paramsTuple?: []; params?: {} }
    'treasury.options': { paramsTuple?: []; params?: {} }
    'treasury.categories': { paramsTuple?: []; params?: {} }
    'treasury.store_category': { paramsTuple?: []; params?: {} }
    'treasury.update_category': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'treasury.accounts': { paramsTuple?: []; params?: {} }
    'treasury.store_account': { paramsTuple?: []; params?: {} }
    'treasury.show_account': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'treasury.update_account': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'treasury.sessions': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'treasury.open_session': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'treasury.close_session': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'treasury.transactions': { paramsTuple?: []; params?: {} }
    'treasury.store_movement': { paramsTuple?: []; params?: {} }
    'treasury.store_transfer': { paramsTuple?: []; params?: {} }
    'treasury.show_transaction': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'treasury.confirm': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'treasury.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'treasury.reverse': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'treasury.events': { paramsTuple?: []; params?: {} }
    'treasury.retry_event': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'titles.index': { paramsTuple?: []; params?: {} }
    'titles.aging': { paramsTuple?: []; params?: {} }
    'titles.sync': { paramsTuple?: []; params?: {} }
    'titles.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'titles.replan': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payments.index': { paramsTuple?: []; params?: {} }
    'payments.options': { paramsTuple?: []; params?: {} }
    'payments.open_titles': { paramsTuple?: []; params?: {} }
    'payments.store': { paramsTuple?: []; params?: {} }
    'payments.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payments.confirm': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payments.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payment_reversals.store': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payment_reversals.index': { paramsTuple?: []; params?: {} }
    'payment_reversals.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payment_reversals.execute': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payment_reversals.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payment_reversals.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_refunds.index': { paramsTuple?: []; params?: {} }
    'finance_refunds.execute': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'supplier_advances.index': { paramsTuple?: []; params?: {} }
    'supplier_advances.store': { paramsTuple?: []; params?: {} }
    'supplier_advances.options': { paramsTuple?: []; params?: {} }
    'supplier_advances.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'supplier_advances.apply': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_collections.versions': { paramsTuple?: []; params?: {} }
    'finance_collections.store_version': { paramsTuple?: []; params?: {} }
    'finance_collections.version': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_collections.update_version': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_collections.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_collections.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_collections.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_collections.portfolio': { paramsTuple?: []; params?: {} }
    'finance_collections.generate': { paramsTuple?: []; params?: {} }
    'finance_collections.actions': { paramsTuple?: []; params?: {} }
    'finance_collections.done': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_collections.cancel_action': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_forecast.entities': { paramsTuple?: []; params?: {} }
    'finance_forecast.show': { paramsTuple?: []; params?: {} }
    'finance_forecast.items': { paramsTuple?: []; params?: {} }
    'finance_forecast.settings': { paramsTuple?: []; params?: {} }
    'finance_forecast.update_settings': { paramsTuple?: []; params?: {} }
    'finance_forecast.update_minimum': { paramsTuple?: []; params?: {} }
    'finance_forecast.actuals': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_forecast.export': { paramsTuple?: []; params?: {} }
    'finance_forecast_scenarios.index': { paramsTuple?: []; params?: {} }
    'finance_forecast_scenarios.store': { paramsTuple?: []; params?: {} }
    'finance_forecast_scenarios.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_forecast_scenarios.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_forecast_scenarios.archive': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_forecast_scenarios.evaluate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_forecast_scenarios.compare': { paramsTuple?: []; params?: {} }
    'finance_forecast_scenarios.versions': { paramsTuple?: []; params?: {} }
    'finance_forecast_scenarios.publish': { paramsTuple?: []; params?: {} }
    'finance_forecast_scenarios.version': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.settings': { paramsTuple?: []; params?: {} }
    'finance_budgets.update_settings': { paramsTuple?: []; params?: {} }
    'finance_budgets.index': { paramsTuple?: []; params?: {} }
    'finance_budgets.options': { paramsTuple?: []; params?: {} }
    'finance_budgets.store': { paramsTuple?: []; params?: {} }
    'finance_budgets.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.revise': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.close': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.report': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.export_report': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.reconciliation': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.version': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.save_lines': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.discard': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.check': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.activate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'batches.index': { paramsTuple?: []; params?: {} }
    'batches.store': { paramsTuple?: []; params?: {} }
    'batches.options': { paramsTuple?: []; params?: {} }
    'batches.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'batches.candidates': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'batches.add_instructions': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'batches.remove_instruction': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'titleId': ParamValue} }
    'batches.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'batches.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'batches.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'batches.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'batches.execute': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'bank_statements.index': { paramsTuple?: []; params?: {} }
    'bank_statements.store': { paramsTuple?: []; params?: {} }
    'bank_statements.options': { paramsTuple?: []; params?: {} }
    'bank_statements.preview': { paramsTuple?: []; params?: {} }
    'bank_statements.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'bank_statements.lines': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'bank_statements.file': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'bank_statements.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reconciliation.accounts': { paramsTuple?: []; params?: {} }
    'reconciliation.workspace': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reconciliation.rules': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reconciliation.auto': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reconciliation.index': { paramsTuple?: []; params?: {} }
    'reconciliation.store': { paramsTuple?: []; params?: {} }
    'reconciliation.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reconciliation.undo': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payments.settings': { paramsTuple?: []; params?: {} }
    'payments.update_settings': { paramsTuple: [ParamValue]; params: {'legalEntityId': ParamValue} }
    'attachments.index': { paramsTuple?: []; params?: {} }
    'attachments.store': { paramsTuple?: []; params?: {} }
    'attachments.download': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'attachments.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'platform.features': { paramsTuple?: []; params?: {} }
    'platform.plans': { paramsTuple?: []; params?: {} }
    'platform.create_plan': { paramsTuple?: []; params?: {} }
    'platform.plan': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'platform.update_plan': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'platform.publish_plan': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'platform.retire_plan': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'platform.tenants': { paramsTuple?: []; params?: {} }
    'platform.create_tenant': { paramsTuple?: []; params?: {} }
    'platform.tenant': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'platform.update_tenant': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'platform.subscription': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'platform.start_subscription': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'platform.set_override': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'feature': ParamValue} }
    'platform.remove_override': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'feature': ParamValue} }
    'platform.transition_subscription': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
  }
  GET: {
    'health.show': { paramsTuple?: []; params?: {} }
    'auth.me': { paramsTuple?: []; params?: {} }
    'account.sessions': { paramsTuple?: []; params?: {} }
    'roles.permissions': { paramsTuple?: []; params?: {} }
    'context.show': { paramsTuple?: []; params?: {} }
    'roles.mine': { paramsTuple?: []; params?: {} }
    'roles.index': { paramsTuple?: []; params?: {} }
    'roles.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'members.index': { paramsTuple?: []; params?: {} }
    'members.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'organization.index': { paramsTuple: [ParamValue]; params: {'kind': ParamValue} }
    'organization.tree': { paramsTuple: [ParamValue]; params: {'kind': ParamValue} }
    'organization.show': { paramsTuple: [ParamValue,ParamValue]; params: {'kind': ParamValue,'id': ParamValue} }
    'organization.dependents': { paramsTuple: [ParamValue,ParamValue]; params: {'kind': ParamValue,'id': ParamValue} }
    'tenant_subscription.show': { paramsTuple?: []; params?: {} }
    'settings.profile': { paramsTuple?: []; params?: {} }
    'settings.settings': { paramsTuple?: []; params?: {} }
    'exchange_rates.index': { paramsTuple?: []; params?: {} }
    'settings.lookup_rate': { paramsTuple?: []; params?: {} }
    'exchange_rates.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'document_series.index': { paramsTuple?: []; params?: {} }
    'document_series.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.preview_series': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendars.index': { paramsTuple?: []; params?: {} }
    'calendars.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.working_days': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'bank_accounts.index': { paramsTuple?: []; params?: {} }
    'bank_accounts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.charts.index': { paramsTuple?: []; params?: {} }
    'accounting.charts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.accounts.index': { paramsTuple?: []; params?: {} }
    'accounting.accounts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.fiscal_years.index': { paramsTuple?: []; params?: {} }
    'accounting.fiscal_years.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.journals.index': { paramsTuple?: []; params?: {} }
    'accounting.journals.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.entries': { paramsTuple?: []; params?: {} }
    'accounting.entry': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.rules': { paramsTuple?: []; params?: {} }
    'accounting.rule': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.events': { paramsTuple?: []; params?: {} }
    'accounting.event': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.dimensions': { paramsTuple?: []; params?: {} }
    'accounting.dimension': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.keys': { paramsTuple?: []; params?: {} }
    'accounting.key': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.allocations': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.analytic_report': { paramsTuple?: []; params?: {} }
    'accounting.trial_balance': { paramsTuple?: []; params?: {} }
    'accounting.ledger': { paramsTuple?: []; params?: {} }
    'closing.checklist': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'closing.year_status': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'statements.templates': { paramsTuple?: []; params?: {} }
    'statements.template': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'statements.generate': { paramsTuple?: []; params?: {} }
    'statements.notes': { paramsTuple?: []; params?: {} }
    'adjustments.schedules': { paramsTuple?: []; params?: {} }
    'adjustments.schedule': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'adjustments.provisions': { paramsTuple?: []; params?: {} }
    'adjustments.provision': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'adjustments.revaluations': { paramsTuple?: []; params?: {} }
    'adjustments.reconciliations': { paramsTuple?: []; params?: {} }
    'adjustments.open_items': { paramsTuple?: []; params?: {} }
    'adjustments.preview_schedules': { paramsTuple?: []; params?: {} }
    'adjustments.preview_revaluation': { paramsTuple?: []; params?: {} }
    'fixed_assets.classes': { paramsTuple?: []; params?: {} }
    'fixed_assets.show_class': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fixed_assets.index': { paramsTuple?: []; params?: {} }
    'fixed_assets.preview': { paramsTuple?: []; params?: {} }
    'fixed_assets.map': { paramsTuple?: []; params?: {} }
    'fixed_assets.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'audit.index': { paramsTuple?: []; params?: {} }
    'notifications.index': { paramsTuple?: []; params?: {} }
    'tasks.index': { paramsTuple?: []; params?: {} }
    'preferences.show': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'dashboard.summary': { paramsTuple?: []; params?: {} }
    'dashboard.search': { paramsTuple?: []; params?: {} }
    'approvals.workflows': { paramsTuple?: []; params?: {} }
    'approvals.workflow': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'approvals.active_workflows': { paramsTuple?: []; params?: {} }
    'approvals.requests': { paramsTuple?: []; params?: {} }
    'approvals.request': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'approvals.delegations': { paramsTuple?: []; params?: {} }
    'employees.index': { paramsTuple?: []; params?: {} }
    'employees.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'leave.types': { paramsTuple?: []; params?: {} }
    'leave.policies': { paramsTuple?: []; params?: {} }
    'leave.policy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'leave.mine': { paramsTuple?: []; params?: {} }
    'leave.summary': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'leave.requests': { paramsTuple?: []; params?: {} }
    'leave.request': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'compensation.components': { paramsTuple?: []; params?: {} }
    'compensation.component': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'compensation.summary': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'compensation.proposals': { paramsTuple?: []; params?: {} }
    'compensation.proposal': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.for_employee': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.index': { paramsTuple?: []; params?: {} }
    'loans.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.rule_sets': { paramsTuple?: []; params?: {} }
    'payroll.rule_set': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.periods': { paramsTuple?: []; params?: {} }
    'payroll.index': { paramsTuple?: []; params?: {} }
    'payroll.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.result': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'resultId': ParamValue} }
    'payroll.payments': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.my_payslips': { paramsTuple?: []; params?: {} }
    'payroll.payslip': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.competencies': { paramsTuple?: []; params?: {} }
    'training.courses': { paramsTuple?: []; params?: {} }
    'training.sessions': { paramsTuple?: []; params?: {} }
    'training.session': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.costs': { paramsTuple?: []; params?: {} }
    'training.employee_training': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.cases': { paramsTuple?: []; params?: {} }
    'training.case': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'portal.me': { paramsTuple?: []; params?: {} }
    'portal.team': { paramsTuple?: []; params?: {} }
    'portal.headcount': { paramsTuple?: []; params?: {} }
    'portal.turnover': { paramsTuple?: []; params?: {} }
    'portal.leave': { paramsTuple?: []; params?: {} }
    'portal.payroll': { paramsTuple?: []; params?: {} }
    'terminations.index': { paramsTuple?: []; params?: {} }
    'terminations.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'career.contracts': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'career.assignments': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'career.contract': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.onboarding': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.settings': { paramsTuple?: []; params?: {} }
    'recruitment.requisitions': { paramsTuple?: []; params?: {} }
    'recruitment.requisition': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.candidates': { paramsTuple?: []; params?: {} }
    'recruitment.candidate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.applications': { paramsTuple?: []; params?: {} }
    'recruitment.application': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.my_interviews': { paramsTuple?: []; params?: {} }
    'catalog.index': { paramsTuple?: []; params?: {} }
    'catalog.lookup': { paramsTuple?: []; params?: {} }
    'catalog.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'catalog.settings_list': { paramsTuple: [ParamValue]; params: {'kind': ParamValue} }
    'warehouses.index': { paramsTuple?: []; params?: {} }
    'warehouses.candidates': { paramsTuple?: []; params?: {} }
    'warehouses.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'stock.balances': { paramsTuple?: []; params?: {} }
    'stock.movements': { paramsTuple?: []; params?: {} }
    'stock.posting': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'stock.reconciliation': { paramsTuple?: []; params?: {} }
    'stock_documents.index': { paramsTuple?: []; params?: {} }
    'stock_documents.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.index': { paramsTuple?: []; params?: {} }
    'transfers.destinations': { paramsTuple?: []; params?: {} }
    'transfers.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'requisitions.index': { paramsTuple?: []; params?: {} }
    'requisitions.options': { paramsTuple?: []; params?: {} }
    'requisitions.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'requisitions.reservations': { paramsTuple?: []; params?: {} }
    'counts.index': { paramsTuple?: []; params?: {} }
    'counts.options': { paramsTuple?: []; params?: {} }
    'counts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'lots.index': { paramsTuple?: []; params?: {} }
    'lots.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'lots.serials': { paramsTuple?: []; params?: {} }
    'lots.serial': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'valuation.index': { paramsTuple?: []; params?: {} }
    'valuation.product': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'valuation.reconciliation': { paramsTuple?: []; params?: {} }
    'valuation.accounts': { paramsTuple?: []; params?: {} }
    'integrations.index': { paramsTuple?: []; params?: {} }
    'integrations.order': { paramsTuple?: []; params?: {} }
    'integrations.accounting_events': { paramsTuple?: []; params?: {} }
    'inventory_reports.alerts': { paramsTuple?: []; params?: {} }
    'inventory_reports.replenishment': { paramsTuple?: []; params?: {} }
    'inventory_reports.expiry': { paramsTuple?: []; params?: {} }
    'inventory_reports.turnover': { paramsTuple?: []; params?: {} }
    'inventory_reports.movements': { paramsTuple?: []; params?: {} }
    'inventory_reports.losses': { paramsTuple?: []; params?: {} }
    'inventory_reports.consumption': { paramsTuple?: []; params?: {} }
    'inventory_reports.valued': { paramsTuple?: []; params?: {} }
    'suppliers.index': { paramsTuple?: []; params?: {} }
    'suppliers.lookup': { paramsTuple?: []; params?: {} }
    'suppliers.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_requisitions.index': { paramsTuple?: []; params?: {} }
    'purchase_requisitions.options': { paramsTuple?: []; params?: {} }
    'purchase_requisitions.demand': { paramsTuple?: []; params?: {} }
    'purchase_requisitions.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.index': { paramsTuple?: []; params?: {} }
    'rfqs.options': { paramsTuple?: []; params?: {} }
    'rfqs.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.award': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_orders.index': { paramsTuple?: []; params?: {} }
    'purchase_orders.options': { paramsTuple?: []; params?: {} }
    'purchase_orders.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'contracts.index': { paramsTuple?: []; params?: {} }
    'contracts.options': { paramsTuple?: []; params?: {} }
    'contracts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'receipts.index': { paramsTuple?: []; params?: {} }
    'receipts.expected': { paramsTuple?: []; params?: {} }
    'receipts.order': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'receipts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invoices.index': { paramsTuple?: []; params?: {} }
    'invoices.order': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invoices.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'returns.index': { paramsTuple?: []; params?: {} }
    'returns.receipt': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'returns.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'credit_notes.index': { paramsTuple?: []; params?: {} }
    'credit_notes.invoice': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'credit_notes.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'procurement_finance.budgets': { paramsTuple?: []; params?: {} }
    'procurement_finance.budget_options': { paramsTuple?: []; params?: {} }
    'procurement_finance.budget': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'procurement_finance.payables': { paramsTuple?: []; params?: {} }
    'procurement_finance.payable': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'evaluations.weights': { paramsTuple?: []; params?: {} }
    'evaluations.ranking': { paramsTuple?: []; params?: {} }
    'evaluations.supplier': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'evaluations.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invoices.tolerances': { paramsTuple?: []; params?: {} }
    'purchase_requisitions.levels': { paramsTuple?: []; params?: {} }
    'suppliers.settings_index': { paramsTuple: [ParamValue]; params: {'kind': ParamValue} }
    'customers.index': { paramsTuple?: []; params?: {} }
    'customers.lookup': { paramsTuple?: []; params?: {} }
    'customers.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'customers.current_version': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'customers.segments': { paramsTuple?: []; params?: {} }
    'pricing.lists': { paramsTuple?: []; params?: {} }
    'pricing.show_list': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.rules': { paramsTuple?: []; params?: {} }
    'pricing.show_rule': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.limits': { paramsTuple?: []; params?: {} }
    'pricing.options': { paramsTuple?: []; params?: {} }
    'fiscal.codes': { paramsTuple?: []; params?: {} }
    'fiscal.code': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.exemptions': { paramsTuple?: []; params?: {} }
    'fiscal.settings': { paramsTuple?: []; params?: {} }
    'fiscal.series': { paramsTuple?: []; params?: {} }
    'fiscal.series_numbers': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal_integration.settings': { paramsTuple?: []; params?: {} }
    'fiscal_integration.index': { paramsTuple?: []; params?: {} }
    'fiscal_integration.for_document': { paramsTuple: [ParamValue,ParamValue]; params: {'type': ParamValue,'documentId': ParamValue} }
    'fiscal_integration.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_invoices.index': { paramsTuple?: []; params?: {} }
    'sales_invoices.options': { paramsTuple?: []; params?: {} }
    'sales_invoices.search_customers': { paramsTuple?: []; params?: {} }
    'sales_invoices.search_products': { paramsTuple?: []; params?: {} }
    'sales_invoices.order_draft': { paramsTuple: [ParamValue]; params: {'orderId': ParamValue} }
    'sales_invoices.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_invoices.pdf': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_receipts.index': { paramsTuple?: []; params?: {} }
    'sales_receipts.options': { paramsTuple?: []; params?: {} }
    'sales_receipts.search_customers': { paramsTuple?: []; params?: {} }
    'sales_receipts.open_items': { paramsTuple: [ParamValue,ParamValue]; params: {'legalEntityId': ParamValue,'customerId': ParamValue} }
    'sales_receipts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_receipts.pdf': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_integration.index': { paramsTuple?: []; params?: {} }
    'sales_integration.for_document': { paramsTuple: [ParamValue]; params: {'documentId': ParamValue} }
    'sales_integration.settlements': { paramsTuple?: []; params?: {} }
    'sales_reports.options': { paramsTuple?: []; params?: {} }
    'sales_reports.show': { paramsTuple: [ParamValue]; params: {'kind': ParamValue} }
    'recurring.index': { paramsTuple?: []; params?: {} }
    'recurring.options': { paramsTuple?: []; params?: {} }
    'recurring.search_customers': { paramsTuple?: []; params?: {} }
    'recurring.search_products': { paramsTuple?: []; params?: {} }
    'recurring.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'collections.index': { paramsTuple?: []; params?: {} }
    'collections.show': { paramsTuple: [ParamValue]; params: {'customerId': ParamValue} }
    'sales_notes.index': { paramsTuple?: []; params?: {} }
    'sales_notes.options': { paramsTuple?: []; params?: {} }
    'sales_notes.search_invoices': { paramsTuple?: []; params?: {} }
    'sales_notes.eligible': { paramsTuple: [ParamValue]; params: {'invoiceId': ParamValue} }
    'sales_notes.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_notes.pdf': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'orders.index': { paramsTuple?: []; params?: {} }
    'orders.options': { paramsTuple?: []; params?: {} }
    'orders.addresses': { paramsTuple: [ParamValue]; params: {'customerId': ParamValue} }
    'orders.search_customers': { paramsTuple?: []; params?: {} }
    'orders.search_products': { paramsTuple?: []; params?: {} }
    'orders.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'quotes.index': { paramsTuple?: []; params?: {} }
    'quotes.options': { paramsTuple?: []; params?: {} }
    'quotes.search_customers': { paramsTuple?: []; params?: {} }
    'quotes.search_products': { paramsTuple?: []; params?: {} }
    'quotes.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.search_customers': { paramsTuple?: []; params?: {} }
    'pricing.search_products': { paramsTuple?: []; params?: {} }
    'treasury.options': { paramsTuple?: []; params?: {} }
    'treasury.categories': { paramsTuple?: []; params?: {} }
    'treasury.accounts': { paramsTuple?: []; params?: {} }
    'treasury.show_account': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'treasury.sessions': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'treasury.transactions': { paramsTuple?: []; params?: {} }
    'treasury.show_transaction': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'treasury.events': { paramsTuple?: []; params?: {} }
    'titles.index': { paramsTuple?: []; params?: {} }
    'titles.aging': { paramsTuple?: []; params?: {} }
    'titles.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payments.index': { paramsTuple?: []; params?: {} }
    'payments.options': { paramsTuple?: []; params?: {} }
    'payments.open_titles': { paramsTuple?: []; params?: {} }
    'payments.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payment_reversals.index': { paramsTuple?: []; params?: {} }
    'payment_reversals.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_refunds.index': { paramsTuple?: []; params?: {} }
    'supplier_advances.index': { paramsTuple?: []; params?: {} }
    'supplier_advances.options': { paramsTuple?: []; params?: {} }
    'supplier_advances.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_collections.versions': { paramsTuple?: []; params?: {} }
    'finance_collections.version': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_collections.portfolio': { paramsTuple?: []; params?: {} }
    'finance_collections.actions': { paramsTuple?: []; params?: {} }
    'finance_forecast.entities': { paramsTuple?: []; params?: {} }
    'finance_forecast.show': { paramsTuple?: []; params?: {} }
    'finance_forecast.items': { paramsTuple?: []; params?: {} }
    'finance_forecast.settings': { paramsTuple?: []; params?: {} }
    'finance_forecast.actuals': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_forecast.export': { paramsTuple?: []; params?: {} }
    'finance_forecast_scenarios.index': { paramsTuple?: []; params?: {} }
    'finance_forecast_scenarios.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_forecast_scenarios.evaluate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_forecast_scenarios.compare': { paramsTuple?: []; params?: {} }
    'finance_forecast_scenarios.versions': { paramsTuple?: []; params?: {} }
    'finance_forecast_scenarios.version': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.settings': { paramsTuple?: []; params?: {} }
    'finance_budgets.index': { paramsTuple?: []; params?: {} }
    'finance_budgets.options': { paramsTuple?: []; params?: {} }
    'finance_budgets.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.report': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.export_report': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.reconciliation': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.version': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.check': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'batches.index': { paramsTuple?: []; params?: {} }
    'batches.options': { paramsTuple?: []; params?: {} }
    'batches.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'batches.candidates': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'bank_statements.index': { paramsTuple?: []; params?: {} }
    'bank_statements.options': { paramsTuple?: []; params?: {} }
    'bank_statements.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'bank_statements.lines': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'bank_statements.file': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reconciliation.accounts': { paramsTuple?: []; params?: {} }
    'reconciliation.workspace': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reconciliation.index': { paramsTuple?: []; params?: {} }
    'reconciliation.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payments.settings': { paramsTuple?: []; params?: {} }
    'attachments.index': { paramsTuple?: []; params?: {} }
    'attachments.download': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'platform.features': { paramsTuple?: []; params?: {} }
    'platform.plans': { paramsTuple?: []; params?: {} }
    'platform.plan': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'platform.tenants': { paramsTuple?: []; params?: {} }
    'platform.tenant': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'platform.subscription': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
  }
  HEAD: {
    'health.show': { paramsTuple?: []; params?: {} }
    'auth.me': { paramsTuple?: []; params?: {} }
    'account.sessions': { paramsTuple?: []; params?: {} }
    'roles.permissions': { paramsTuple?: []; params?: {} }
    'context.show': { paramsTuple?: []; params?: {} }
    'roles.mine': { paramsTuple?: []; params?: {} }
    'roles.index': { paramsTuple?: []; params?: {} }
    'roles.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'members.index': { paramsTuple?: []; params?: {} }
    'members.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'organization.index': { paramsTuple: [ParamValue]; params: {'kind': ParamValue} }
    'organization.tree': { paramsTuple: [ParamValue]; params: {'kind': ParamValue} }
    'organization.show': { paramsTuple: [ParamValue,ParamValue]; params: {'kind': ParamValue,'id': ParamValue} }
    'organization.dependents': { paramsTuple: [ParamValue,ParamValue]; params: {'kind': ParamValue,'id': ParamValue} }
    'tenant_subscription.show': { paramsTuple?: []; params?: {} }
    'settings.profile': { paramsTuple?: []; params?: {} }
    'settings.settings': { paramsTuple?: []; params?: {} }
    'exchange_rates.index': { paramsTuple?: []; params?: {} }
    'settings.lookup_rate': { paramsTuple?: []; params?: {} }
    'exchange_rates.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'document_series.index': { paramsTuple?: []; params?: {} }
    'document_series.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.preview_series': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendars.index': { paramsTuple?: []; params?: {} }
    'calendars.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.working_days': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'bank_accounts.index': { paramsTuple?: []; params?: {} }
    'bank_accounts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.charts.index': { paramsTuple?: []; params?: {} }
    'accounting.charts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.accounts.index': { paramsTuple?: []; params?: {} }
    'accounting.accounts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.fiscal_years.index': { paramsTuple?: []; params?: {} }
    'accounting.fiscal_years.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.journals.index': { paramsTuple?: []; params?: {} }
    'accounting.journals.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.entries': { paramsTuple?: []; params?: {} }
    'accounting.entry': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.rules': { paramsTuple?: []; params?: {} }
    'accounting.rule': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.events': { paramsTuple?: []; params?: {} }
    'accounting.event': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.dimensions': { paramsTuple?: []; params?: {} }
    'accounting.dimension': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.keys': { paramsTuple?: []; params?: {} }
    'accounting.key': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.allocations': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.analytic_report': { paramsTuple?: []; params?: {} }
    'accounting.trial_balance': { paramsTuple?: []; params?: {} }
    'accounting.ledger': { paramsTuple?: []; params?: {} }
    'closing.checklist': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'closing.year_status': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'statements.templates': { paramsTuple?: []; params?: {} }
    'statements.template': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'statements.generate': { paramsTuple?: []; params?: {} }
    'statements.notes': { paramsTuple?: []; params?: {} }
    'adjustments.schedules': { paramsTuple?: []; params?: {} }
    'adjustments.schedule': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'adjustments.provisions': { paramsTuple?: []; params?: {} }
    'adjustments.provision': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'adjustments.revaluations': { paramsTuple?: []; params?: {} }
    'adjustments.reconciliations': { paramsTuple?: []; params?: {} }
    'adjustments.open_items': { paramsTuple?: []; params?: {} }
    'adjustments.preview_schedules': { paramsTuple?: []; params?: {} }
    'adjustments.preview_revaluation': { paramsTuple?: []; params?: {} }
    'fixed_assets.classes': { paramsTuple?: []; params?: {} }
    'fixed_assets.show_class': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fixed_assets.index': { paramsTuple?: []; params?: {} }
    'fixed_assets.preview': { paramsTuple?: []; params?: {} }
    'fixed_assets.map': { paramsTuple?: []; params?: {} }
    'fixed_assets.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'audit.index': { paramsTuple?: []; params?: {} }
    'notifications.index': { paramsTuple?: []; params?: {} }
    'tasks.index': { paramsTuple?: []; params?: {} }
    'preferences.show': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'dashboard.summary': { paramsTuple?: []; params?: {} }
    'dashboard.search': { paramsTuple?: []; params?: {} }
    'approvals.workflows': { paramsTuple?: []; params?: {} }
    'approvals.workflow': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'approvals.active_workflows': { paramsTuple?: []; params?: {} }
    'approvals.requests': { paramsTuple?: []; params?: {} }
    'approvals.request': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'approvals.delegations': { paramsTuple?: []; params?: {} }
    'employees.index': { paramsTuple?: []; params?: {} }
    'employees.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'leave.types': { paramsTuple?: []; params?: {} }
    'leave.policies': { paramsTuple?: []; params?: {} }
    'leave.policy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'leave.mine': { paramsTuple?: []; params?: {} }
    'leave.summary': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'leave.requests': { paramsTuple?: []; params?: {} }
    'leave.request': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'compensation.components': { paramsTuple?: []; params?: {} }
    'compensation.component': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'compensation.summary': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'compensation.proposals': { paramsTuple?: []; params?: {} }
    'compensation.proposal': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.for_employee': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.index': { paramsTuple?: []; params?: {} }
    'loans.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.rule_sets': { paramsTuple?: []; params?: {} }
    'payroll.rule_set': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.periods': { paramsTuple?: []; params?: {} }
    'payroll.index': { paramsTuple?: []; params?: {} }
    'payroll.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.result': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'resultId': ParamValue} }
    'payroll.payments': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.my_payslips': { paramsTuple?: []; params?: {} }
    'payroll.payslip': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.competencies': { paramsTuple?: []; params?: {} }
    'training.courses': { paramsTuple?: []; params?: {} }
    'training.sessions': { paramsTuple?: []; params?: {} }
    'training.session': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.costs': { paramsTuple?: []; params?: {} }
    'training.employee_training': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.cases': { paramsTuple?: []; params?: {} }
    'training.case': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'portal.me': { paramsTuple?: []; params?: {} }
    'portal.team': { paramsTuple?: []; params?: {} }
    'portal.headcount': { paramsTuple?: []; params?: {} }
    'portal.turnover': { paramsTuple?: []; params?: {} }
    'portal.leave': { paramsTuple?: []; params?: {} }
    'portal.payroll': { paramsTuple?: []; params?: {} }
    'terminations.index': { paramsTuple?: []; params?: {} }
    'terminations.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'career.contracts': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'career.assignments': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'career.contract': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.onboarding': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.settings': { paramsTuple?: []; params?: {} }
    'recruitment.requisitions': { paramsTuple?: []; params?: {} }
    'recruitment.requisition': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.candidates': { paramsTuple?: []; params?: {} }
    'recruitment.candidate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.applications': { paramsTuple?: []; params?: {} }
    'recruitment.application': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.my_interviews': { paramsTuple?: []; params?: {} }
    'catalog.index': { paramsTuple?: []; params?: {} }
    'catalog.lookup': { paramsTuple?: []; params?: {} }
    'catalog.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'catalog.settings_list': { paramsTuple: [ParamValue]; params: {'kind': ParamValue} }
    'warehouses.index': { paramsTuple?: []; params?: {} }
    'warehouses.candidates': { paramsTuple?: []; params?: {} }
    'warehouses.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'stock.balances': { paramsTuple?: []; params?: {} }
    'stock.movements': { paramsTuple?: []; params?: {} }
    'stock.posting': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'stock.reconciliation': { paramsTuple?: []; params?: {} }
    'stock_documents.index': { paramsTuple?: []; params?: {} }
    'stock_documents.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.index': { paramsTuple?: []; params?: {} }
    'transfers.destinations': { paramsTuple?: []; params?: {} }
    'transfers.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'requisitions.index': { paramsTuple?: []; params?: {} }
    'requisitions.options': { paramsTuple?: []; params?: {} }
    'requisitions.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'requisitions.reservations': { paramsTuple?: []; params?: {} }
    'counts.index': { paramsTuple?: []; params?: {} }
    'counts.options': { paramsTuple?: []; params?: {} }
    'counts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'lots.index': { paramsTuple?: []; params?: {} }
    'lots.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'lots.serials': { paramsTuple?: []; params?: {} }
    'lots.serial': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'valuation.index': { paramsTuple?: []; params?: {} }
    'valuation.product': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'valuation.reconciliation': { paramsTuple?: []; params?: {} }
    'valuation.accounts': { paramsTuple?: []; params?: {} }
    'integrations.index': { paramsTuple?: []; params?: {} }
    'integrations.order': { paramsTuple?: []; params?: {} }
    'integrations.accounting_events': { paramsTuple?: []; params?: {} }
    'inventory_reports.alerts': { paramsTuple?: []; params?: {} }
    'inventory_reports.replenishment': { paramsTuple?: []; params?: {} }
    'inventory_reports.expiry': { paramsTuple?: []; params?: {} }
    'inventory_reports.turnover': { paramsTuple?: []; params?: {} }
    'inventory_reports.movements': { paramsTuple?: []; params?: {} }
    'inventory_reports.losses': { paramsTuple?: []; params?: {} }
    'inventory_reports.consumption': { paramsTuple?: []; params?: {} }
    'inventory_reports.valued': { paramsTuple?: []; params?: {} }
    'suppliers.index': { paramsTuple?: []; params?: {} }
    'suppliers.lookup': { paramsTuple?: []; params?: {} }
    'suppliers.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_requisitions.index': { paramsTuple?: []; params?: {} }
    'purchase_requisitions.options': { paramsTuple?: []; params?: {} }
    'purchase_requisitions.demand': { paramsTuple?: []; params?: {} }
    'purchase_requisitions.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.index': { paramsTuple?: []; params?: {} }
    'rfqs.options': { paramsTuple?: []; params?: {} }
    'rfqs.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.award': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_orders.index': { paramsTuple?: []; params?: {} }
    'purchase_orders.options': { paramsTuple?: []; params?: {} }
    'purchase_orders.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'contracts.index': { paramsTuple?: []; params?: {} }
    'contracts.options': { paramsTuple?: []; params?: {} }
    'contracts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'receipts.index': { paramsTuple?: []; params?: {} }
    'receipts.expected': { paramsTuple?: []; params?: {} }
    'receipts.order': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'receipts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invoices.index': { paramsTuple?: []; params?: {} }
    'invoices.order': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invoices.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'returns.index': { paramsTuple?: []; params?: {} }
    'returns.receipt': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'returns.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'credit_notes.index': { paramsTuple?: []; params?: {} }
    'credit_notes.invoice': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'credit_notes.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'procurement_finance.budgets': { paramsTuple?: []; params?: {} }
    'procurement_finance.budget_options': { paramsTuple?: []; params?: {} }
    'procurement_finance.budget': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'procurement_finance.payables': { paramsTuple?: []; params?: {} }
    'procurement_finance.payable': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'evaluations.weights': { paramsTuple?: []; params?: {} }
    'evaluations.ranking': { paramsTuple?: []; params?: {} }
    'evaluations.supplier': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'evaluations.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invoices.tolerances': { paramsTuple?: []; params?: {} }
    'purchase_requisitions.levels': { paramsTuple?: []; params?: {} }
    'suppliers.settings_index': { paramsTuple: [ParamValue]; params: {'kind': ParamValue} }
    'customers.index': { paramsTuple?: []; params?: {} }
    'customers.lookup': { paramsTuple?: []; params?: {} }
    'customers.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'customers.current_version': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'customers.segments': { paramsTuple?: []; params?: {} }
    'pricing.lists': { paramsTuple?: []; params?: {} }
    'pricing.show_list': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.rules': { paramsTuple?: []; params?: {} }
    'pricing.show_rule': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.limits': { paramsTuple?: []; params?: {} }
    'pricing.options': { paramsTuple?: []; params?: {} }
    'fiscal.codes': { paramsTuple?: []; params?: {} }
    'fiscal.code': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.exemptions': { paramsTuple?: []; params?: {} }
    'fiscal.settings': { paramsTuple?: []; params?: {} }
    'fiscal.series': { paramsTuple?: []; params?: {} }
    'fiscal.series_numbers': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal_integration.settings': { paramsTuple?: []; params?: {} }
    'fiscal_integration.index': { paramsTuple?: []; params?: {} }
    'fiscal_integration.for_document': { paramsTuple: [ParamValue,ParamValue]; params: {'type': ParamValue,'documentId': ParamValue} }
    'fiscal_integration.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_invoices.index': { paramsTuple?: []; params?: {} }
    'sales_invoices.options': { paramsTuple?: []; params?: {} }
    'sales_invoices.search_customers': { paramsTuple?: []; params?: {} }
    'sales_invoices.search_products': { paramsTuple?: []; params?: {} }
    'sales_invoices.order_draft': { paramsTuple: [ParamValue]; params: {'orderId': ParamValue} }
    'sales_invoices.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_invoices.pdf': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_receipts.index': { paramsTuple?: []; params?: {} }
    'sales_receipts.options': { paramsTuple?: []; params?: {} }
    'sales_receipts.search_customers': { paramsTuple?: []; params?: {} }
    'sales_receipts.open_items': { paramsTuple: [ParamValue,ParamValue]; params: {'legalEntityId': ParamValue,'customerId': ParamValue} }
    'sales_receipts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_receipts.pdf': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_integration.index': { paramsTuple?: []; params?: {} }
    'sales_integration.for_document': { paramsTuple: [ParamValue]; params: {'documentId': ParamValue} }
    'sales_integration.settlements': { paramsTuple?: []; params?: {} }
    'sales_reports.options': { paramsTuple?: []; params?: {} }
    'sales_reports.show': { paramsTuple: [ParamValue]; params: {'kind': ParamValue} }
    'recurring.index': { paramsTuple?: []; params?: {} }
    'recurring.options': { paramsTuple?: []; params?: {} }
    'recurring.search_customers': { paramsTuple?: []; params?: {} }
    'recurring.search_products': { paramsTuple?: []; params?: {} }
    'recurring.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'collections.index': { paramsTuple?: []; params?: {} }
    'collections.show': { paramsTuple: [ParamValue]; params: {'customerId': ParamValue} }
    'sales_notes.index': { paramsTuple?: []; params?: {} }
    'sales_notes.options': { paramsTuple?: []; params?: {} }
    'sales_notes.search_invoices': { paramsTuple?: []; params?: {} }
    'sales_notes.eligible': { paramsTuple: [ParamValue]; params: {'invoiceId': ParamValue} }
    'sales_notes.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_notes.pdf': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'orders.index': { paramsTuple?: []; params?: {} }
    'orders.options': { paramsTuple?: []; params?: {} }
    'orders.addresses': { paramsTuple: [ParamValue]; params: {'customerId': ParamValue} }
    'orders.search_customers': { paramsTuple?: []; params?: {} }
    'orders.search_products': { paramsTuple?: []; params?: {} }
    'orders.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'quotes.index': { paramsTuple?: []; params?: {} }
    'quotes.options': { paramsTuple?: []; params?: {} }
    'quotes.search_customers': { paramsTuple?: []; params?: {} }
    'quotes.search_products': { paramsTuple?: []; params?: {} }
    'quotes.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.search_customers': { paramsTuple?: []; params?: {} }
    'pricing.search_products': { paramsTuple?: []; params?: {} }
    'treasury.options': { paramsTuple?: []; params?: {} }
    'treasury.categories': { paramsTuple?: []; params?: {} }
    'treasury.accounts': { paramsTuple?: []; params?: {} }
    'treasury.show_account': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'treasury.sessions': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'treasury.transactions': { paramsTuple?: []; params?: {} }
    'treasury.show_transaction': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'treasury.events': { paramsTuple?: []; params?: {} }
    'titles.index': { paramsTuple?: []; params?: {} }
    'titles.aging': { paramsTuple?: []; params?: {} }
    'titles.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payments.index': { paramsTuple?: []; params?: {} }
    'payments.options': { paramsTuple?: []; params?: {} }
    'payments.open_titles': { paramsTuple?: []; params?: {} }
    'payments.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payment_reversals.index': { paramsTuple?: []; params?: {} }
    'payment_reversals.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_refunds.index': { paramsTuple?: []; params?: {} }
    'supplier_advances.index': { paramsTuple?: []; params?: {} }
    'supplier_advances.options': { paramsTuple?: []; params?: {} }
    'supplier_advances.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_collections.versions': { paramsTuple?: []; params?: {} }
    'finance_collections.version': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_collections.portfolio': { paramsTuple?: []; params?: {} }
    'finance_collections.actions': { paramsTuple?: []; params?: {} }
    'finance_forecast.entities': { paramsTuple?: []; params?: {} }
    'finance_forecast.show': { paramsTuple?: []; params?: {} }
    'finance_forecast.items': { paramsTuple?: []; params?: {} }
    'finance_forecast.settings': { paramsTuple?: []; params?: {} }
    'finance_forecast.actuals': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_forecast.export': { paramsTuple?: []; params?: {} }
    'finance_forecast_scenarios.index': { paramsTuple?: []; params?: {} }
    'finance_forecast_scenarios.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_forecast_scenarios.evaluate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_forecast_scenarios.compare': { paramsTuple?: []; params?: {} }
    'finance_forecast_scenarios.versions': { paramsTuple?: []; params?: {} }
    'finance_forecast_scenarios.version': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.settings': { paramsTuple?: []; params?: {} }
    'finance_budgets.index': { paramsTuple?: []; params?: {} }
    'finance_budgets.options': { paramsTuple?: []; params?: {} }
    'finance_budgets.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.report': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.export_report': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.reconciliation': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.version': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.check': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'batches.index': { paramsTuple?: []; params?: {} }
    'batches.options': { paramsTuple?: []; params?: {} }
    'batches.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'batches.candidates': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'bank_statements.index': { paramsTuple?: []; params?: {} }
    'bank_statements.options': { paramsTuple?: []; params?: {} }
    'bank_statements.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'bank_statements.lines': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'bank_statements.file': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reconciliation.accounts': { paramsTuple?: []; params?: {} }
    'reconciliation.workspace': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reconciliation.index': { paramsTuple?: []; params?: {} }
    'reconciliation.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payments.settings': { paramsTuple?: []; params?: {} }
    'attachments.index': { paramsTuple?: []; params?: {} }
    'attachments.download': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'platform.features': { paramsTuple?: []; params?: {} }
    'platform.plans': { paramsTuple?: []; params?: {} }
    'platform.plan': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'platform.tenants': { paramsTuple?: []; params?: {} }
    'platform.tenant': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'platform.subscription': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
  }
  POST: {
    'auth.login': { paramsTuple?: []; params?: {} }
    'account.forgot_password': { paramsTuple?: []; params?: {} }
    'account.reset_password': { paramsTuple?: []; params?: {} }
    'invitation.accept': { paramsTuple?: []; params?: {} }
    'auth.logout': { paramsTuple?: []; params?: {} }
    'roles.store': { paramsTuple?: []; params?: {} }
    'members.invite': { paramsTuple?: []; params?: {} }
    'members.resend_invitation': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'members.suspend': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'members.reactivate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'members.assign_role': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'organization.store': { paramsTuple: [ParamValue]; params: {'kind': ParamValue} }
    'exchange_rates.store': { paramsTuple?: []; params?: {} }
    'document_series.store': { paramsTuple?: []; params?: {} }
    'calendars.store': { paramsTuple?: []; params?: {} }
    'settings.add_holiday': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'bank_accounts.store': { paramsTuple?: []; params?: {} }
    'accounting.simulate': { paramsTuple?: []; params?: {} }
    'accounting.charts.store': { paramsTuple?: []; params?: {} }
    'accounting.accounts.store': { paramsTuple?: []; params?: {} }
    'accounting.fiscal_years.store': { paramsTuple?: []; params?: {} }
    'accounting.journals.store': { paramsTuple?: []; params?: {} }
    'accounting.create_rule': { paramsTuple?: []; params?: {} }
    'accounting.create_dimension': { paramsTuple?: []; params?: {} }
    'accounting.create_value': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.create_key': { paramsTuple?: []; params?: {} }
    'accounting.validate_opening': { paramsTuple?: []; params?: {} }
    'accounting.import_opening': { paramsTuple?: []; params?: {} }
    'accounting.submit_event': { paramsTuple?: []; params?: {} }
    'accounting.retry_event': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'closing.close_period': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.reopen_period': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.create_entry': { paramsTuple?: []; params?: {} }
    'accounting.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.post': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.reverse': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'closing.add_task': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'closing.copy_tasks': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'closing.close_year': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'closing.reopen_year': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'statements.create_template': { paramsTuple?: []; params?: {} }
    'statements.publish_template': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'statements.new_version': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'statements.create_note': { paramsTuple?: []; params?: {} }
    'adjustments.create_schedule': { paramsTuple?: []; params?: {} }
    'adjustments.generate_schedules': { paramsTuple?: []; params?: {} }
    'adjustments.create_provision': { paramsTuple?: []; params?: {} }
    'adjustments.move_provision': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'adjustments.revalue': { paramsTuple?: []; params?: {} }
    'adjustments.reconcile': { paramsTuple?: []; params?: {} }
    'fixed_assets.create_class': { paramsTuple?: []; params?: {} }
    'fixed_assets.store': { paramsTuple?: []; params?: {} }
    'fixed_assets.transfer': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fixed_assets.acquire': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fixed_assets.dispose': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fixed_assets.reverse_acquisition': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fixed_assets.reverse_disposal': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fixed_assets.run': { paramsTuple?: []; params?: {} }
    'fixed_assets.undo': { paramsTuple?: []; params?: {} }
    'notifications.read_all': { paramsTuple?: []; params?: {} }
    'notifications.read': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'approvals.create_workflow': { paramsTuple?: []; params?: {} }
    'approvals.publish_workflow': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'approvals.retire_workflow': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'approvals.submit': { paramsTuple?: []; params?: {} }
    'approvals.decide': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'approvals.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'approvals.create_delegation': { paramsTuple?: []; params?: {} }
    'approvals.revoke_delegation': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'employees.store': { paramsTuple?: []; params?: {} }
    'employees.set_status': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'leave.create_type': { paramsTuple?: []; params?: {} }
    'leave.create_policy': { paramsTuple?: []; params?: {} }
    'leave.publish_policy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'leave.accrue': { paramsTuple?: []; params?: {} }
    'leave.adjust': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'leave.create_request': { paramsTuple?: []; params?: {} }
    'leave.preview': { paramsTuple?: []; params?: {} }
    'leave.decide': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'leave.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'compensation.create_component': { paramsTuple?: []; params?: {} }
    'compensation.add_incidence': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'compensation.create_proposal': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'compensation.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'compensation.decide': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'compensation.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.store': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.decide': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.pay': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'installmentId': ParamValue} }
    'payroll.create_rule_set': { paramsTuple?: []; params?: {} }
    'payroll.publish_rule_set': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.verify_rule_set': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.simulate_rule_set': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.confirm_rule_set': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.store': { paramsTuple?: []; params?: {} }
    'payroll.set_excluded': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.calculate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.decide': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.close': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.pay': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.account': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.create_competency': { paramsTuple?: []; params?: {} }
    'training.create_course': { paramsTuple?: []; params?: {} }
    'training.create_session': { paramsTuple?: []; params?: {} }
    'training.enroll': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.complete': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.cancel_session': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.result': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.assess': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.add_certificate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.open_case': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.case_event': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.review_case': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.close_case': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'terminations.store': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'terminations.add_line': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'terminations.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'terminations.decide': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'terminations.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'terminations.settlement': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'terminations.complete': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'terminations.add_task': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'career.create_contract': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'career.move': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'career.activate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'career.suspend': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'career.resume': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'career.terminate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'career.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'career.amend': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.create_onboarding_task': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.create_requisition': { paramsTuple?: []; params?: {} }
    'recruitment.submit_requisition': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.decide_requisition': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.close_requisition': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.cancel_requisition': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.create_candidate': { paramsTuple?: []; params?: {} }
    'recruitment.create_application': { paramsTuple?: []; params?: {} }
    'recruitment.change_stage': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.schedule_interview': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.evaluate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.create_offer': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.submit_offer': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.decide_offer': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.respond_offer': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.cancel_offer': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.hire': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'catalog.store': { paramsTuple?: []; params?: {} }
    'catalog.store_variant': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'catalog.settings_create': { paramsTuple: [ParamValue]; params: {'kind': ParamValue} }
    'warehouses.store': { paramsTuple?: []; params?: {} }
    'warehouses.add_locations': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'stock.change_status': { paramsTuple?: []; params?: {} }
    'stock_documents.store': { paramsTuple?: []; params?: {} }
    'stock_documents.check': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'stock_documents.reopen': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'stock_documents.confirm': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'stock_documents.close': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'stock_documents.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'stock_documents.reverse': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.store': { paramsTuple?: []; params?: {} }
    'transfers.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.accept': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.pick': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.dispatch': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.receive': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.close': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'requisitions.store': { paramsTuple?: []; params?: {} }
    'requisitions.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'requisitions.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'requisitions.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'requisitions.pick': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'requisitions.issue': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'requisitions.release': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'requisitions.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'counts.store': { paramsTuple?: []; params?: {} }
    'counts.start': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'counts.count': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'counts.add_line': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'counts.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'counts.justify': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'counts.recount': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'counts.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'counts.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'lots.block': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'lots.unblock': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'lots.recall': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'valuation.adjust': { paramsTuple?: []; params?: {} }
    'integrations.post': { paramsTuple: [ParamValue]; params: {'kind': ParamValue} }
    'integrations.retry': { paramsTuple?: []; params?: {} }
    'suppliers.store': { paramsTuple?: []; params?: {} }
    'suppliers.add_contact': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'suppliers.add_bank_account': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'suppliers.bank_account_action': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'action': ParamValue} }
    'suppliers.add_document': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'suppliers.deactivate_document': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'suppliers.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'suppliers.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'suppliers.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'suppliers.suspend': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_requisitions.store': { paramsTuple?: []; params?: {} }
    'purchase_requisitions.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_requisitions.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_requisitions.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_requisitions.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_requisitions.close': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_requisitions.copy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.store': { paramsTuple?: []; params?: {} }
    'rfqs.invite': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.issue': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.amend': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.quote': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.open': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.compare': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.create_award': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.submit_award': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.approve_award': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.reject_award': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.cancel_award': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.decline': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.withdraw': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_orders.store': { paramsTuple?: []; params?: {} }
    'purchase_orders.from_award': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_orders.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_orders.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_orders.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_orders.issue': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_orders.revise': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_orders.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_orders.close': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'contracts.store': { paramsTuple?: []; params?: {} }
    'contracts.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'contracts.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'contracts.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'contracts.propose': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'contracts.transition': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'action': ParamValue} }
    'contracts.amendment': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'action': ParamValue} }
    'receipts.store': { paramsTuple?: []; params?: {} }
    'receipts.confirm': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'receipts.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'receipts.reverse': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invoices.store': { paramsTuple?: []; params?: {} }
    'invoices.validate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invoices.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invoices.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invoices.refuse': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invoices.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'returns.store': { paramsTuple?: []; params?: {} }
    'returns.confirm': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'returns.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'credit_notes.store': { paramsTuple?: []; params?: {} }
    'credit_notes.validate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'credit_notes.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'procurement_finance.create_budget': { paramsTuple?: []; params?: {} }
    'procurement_finance.pay': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'procurement_finance.retry': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'evaluations.publish': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_requisitions.create_level': { paramsTuple?: []; params?: {} }
    'suppliers.settings_store': { paramsTuple: [ParamValue]; params: {'kind': ParamValue} }
    'customers.store': { paramsTuple?: []; params?: {} }
    'customers.credit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'customers.status': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'customers.add_address': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'customers.add_contact': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'customers.create_segment': { paramsTuple?: []; params?: {} }
    'pricing.create_list': { paramsTuple?: []; params?: {} }
    'pricing.add_line': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.copy_list': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.submit_list': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.approve_list': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.reject_list': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.deactivate_list': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.create_rule': { paramsTuple?: []; params?: {} }
    'pricing.submit_rule': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.approve_rule': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.reject_rule': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.deactivate_rule': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.resolve': { paramsTuple?: []; params?: {} }
    'fiscal.create_code': { paramsTuple?: []; params?: {} }
    'fiscal.add_rate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.confirm_rate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.retire_rate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.create_exemption': { paramsTuple?: []; params?: {} }
    'fiscal.confirm_exemption': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.retire_exemption': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.create_series': { paramsTuple?: []; params?: {} }
    'fiscal.activate_series': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.close_series': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.simulate': { paramsTuple?: []; params?: {} }
    'fiscal_integration.contingency': { paramsTuple: [ParamValue]; params: {'legalEntityId': ParamValue} }
    'fiscal_integration.process_queue': { paramsTuple?: []; params?: {} }
    'fiscal_integration.process_one': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal_integration.requeue': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_invoices.store': { paramsTuple?: []; params?: {} }
    'sales_invoices.issue': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_invoices.discard': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_receipts.store': { paramsTuple?: []; params?: {} }
    'sales_receipts.confirm': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_receipts.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_receipts.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_receipts.apply_advance': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_receipts.refund_advance': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_integration.retry_failed': { paramsTuple?: []; params?: {} }
    'sales_integration.retry': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recurring.generate_all': { paramsTuple?: []; params?: {} }
    'recurring.store': { paramsTuple?: []; params?: {} }
    'recurring.add_version': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recurring.activate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recurring.suspend': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recurring.resume': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recurring.end': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recurring.generate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recurring.approve_version': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recurring.discard_version': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'collections.store_promise': { paramsTuple: [ParamValue]; params: {'customerId': ParamValue} }
    'collections.store_activity': { paramsTuple: [ParamValue]; params: {'customerId': ParamValue} }
    'collections.cancel_promise': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_notes.store': { paramsTuple?: []; params?: {} }
    'sales_notes.issue': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_notes.discard': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_notes.apply_credit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_notes.store_refund': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_notes.confirm_refund': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_notes.reject_refund': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_notes.cancel_refund': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'orders.store': { paramsTuple?: []; params?: {} }
    'orders.from_quote': { paramsTuple?: []; params?: {} }
    'orders.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'orders.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'orders.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'orders.reserve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'orders.release': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'orders.deliver': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'orders.return_goods': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'orders.close': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'orders.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'quotes.store': { paramsTuple?: []; params?: {} }
    'quotes.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'quotes.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'quotes.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'quotes.send': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'quotes.accept': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'quotes.decline': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'quotes.revise': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'quotes.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'treasury.store_category': { paramsTuple?: []; params?: {} }
    'treasury.store_account': { paramsTuple?: []; params?: {} }
    'treasury.open_session': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'treasury.close_session': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'treasury.store_movement': { paramsTuple?: []; params?: {} }
    'treasury.store_transfer': { paramsTuple?: []; params?: {} }
    'treasury.confirm': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'treasury.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'treasury.reverse': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'treasury.retry_event': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'titles.sync': { paramsTuple?: []; params?: {} }
    'titles.replan': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payments.store': { paramsTuple?: []; params?: {} }
    'payments.confirm': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payments.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payment_reversals.store': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payment_reversals.execute': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payment_reversals.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payment_reversals.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_refunds.execute': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'supplier_advances.store': { paramsTuple?: []; params?: {} }
    'supplier_advances.apply': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_collections.store_version': { paramsTuple?: []; params?: {} }
    'finance_collections.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_collections.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_collections.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_collections.generate': { paramsTuple?: []; params?: {} }
    'finance_collections.done': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_collections.cancel_action': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_forecast_scenarios.store': { paramsTuple?: []; params?: {} }
    'finance_forecast_scenarios.archive': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_forecast_scenarios.publish': { paramsTuple?: []; params?: {} }
    'finance_budgets.store': { paramsTuple?: []; params?: {} }
    'finance_budgets.revise': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.close': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.discard': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.activate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'batches.store': { paramsTuple?: []; params?: {} }
    'batches.add_instructions': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'batches.remove_instruction': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'titleId': ParamValue} }
    'batches.submit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'batches.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'batches.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'batches.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'batches.execute': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'bank_statements.store': { paramsTuple?: []; params?: {} }
    'bank_statements.preview': { paramsTuple?: []; params?: {} }
    'bank_statements.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reconciliation.auto': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reconciliation.store': { paramsTuple?: []; params?: {} }
    'reconciliation.undo': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'attachments.store': { paramsTuple?: []; params?: {} }
    'platform.create_plan': { paramsTuple?: []; params?: {} }
    'platform.publish_plan': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'platform.retire_plan': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'platform.create_tenant': { paramsTuple?: []; params?: {} }
    'platform.start_subscription': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'platform.transition_subscription': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
  }
  DELETE: {
    'account.revoke_session': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'roles.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'members.revoke_invitation': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'members.unassign_role': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'assignmentId': ParamValue} }
    'settings.remove_holiday': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'holidayId': ParamValue} }
    'accounting.delete_entry': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'closing.delete_task': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'statements.delete_template': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'statements.delete_note': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'adjustments.undo_reconciliation': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fixed_assets.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'approvals.delete_workflow': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.delete_rule_set': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'terminations.remove_line': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'lineId': ParamValue} }
    'rfqs.uninvite': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.remove_line': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'lineId': ParamValue} }
    'pricing.remove_limit': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.delete_rate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'attachments.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'platform.remove_override': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'feature': ParamValue} }
  }
  PATCH: {
    'roles.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'organization.update': { paramsTuple: [ParamValue,ParamValue]; params: {'kind': ParamValue,'id': ParamValue} }
    'exchange_rates.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'document_series.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'calendars.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'bank_accounts.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.charts.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.accounts.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.fiscal_years.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.journals.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.update_rule': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.update_dimension': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.update_value': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'valueId': ParamValue} }
    'accounting.update_key': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounting.update_entry': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'closing.update_task': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'statements.update_template': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'statements.update_note': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'adjustments.update_schedule': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'adjustments.update_provision': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fixed_assets.update_class': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fixed_assets.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'approvals.update_workflow': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'employees.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'leave.update_type': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'leave.update_policy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'compensation.update_component': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'compensation.update_proposal': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'loans.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payroll.update_rule_set': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.update_competency': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'training.update_course': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'portal.update_me': { paramsTuple?: []; params?: {} }
    'terminations.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'terminations.update_line': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'lineId': ParamValue} }
    'terminations.set_task': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'career.update_contract': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.update_onboarding_task': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.update_requisition': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.update_candidate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.update_interview': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.update_offer': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'catalog.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'catalog.update_variant': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'catalog.settings_update': { paramsTuple: [ParamValue,ParamValue]; params: {'kind': ParamValue,'id': ParamValue} }
    'warehouses.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'warehouses.update_location': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'suppliers.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'suppliers.update_contact': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'contactId': ParamValue} }
    'purchase_requisitions.update_level': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'suppliers.settings_update': { paramsTuple: [ParamValue,ParamValue]; params: {'kind': ParamValue,'id': ParamValue} }
    'customers.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'customers.update_address': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'addressId': ParamValue} }
    'customers.update_contact': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'contactId': ParamValue} }
    'customers.update_segment': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.update_list': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'pricing.update_line': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'lineId': ParamValue} }
    'pricing.update_rule': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.update_code': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.update_rate': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.update_exemption': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'fiscal.update_series': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_invoices.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recurring.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recurring.update_version': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'sales_notes.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'orders.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'quotes.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'treasury.update_category': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'treasury.update_account': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_collections.update_version': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'platform.update_plan': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'platform.update_tenant': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
  }
  PUT: {
    'settings.update_profile': { paramsTuple?: []; params?: {} }
    'settings.update_settings': { paramsTuple?: []; params?: {} }
    'accounting.set_allocations': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'lineNo': ParamValue} }
    'preferences.update': { paramsTuple: [ParamValue]; params: {'key': ParamValue} }
    'payroll.set_input': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recruitment.update_settings': { paramsTuple?: []; params?: {} }
    'warehouses.set_access': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'stock_documents.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'requisitions.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'counts.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'valuation.set_accounts': { paramsTuple?: []; params?: {} }
    'purchase_requisitions.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rfqs.update_award': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'purchase_orders.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'contracts.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'receipts.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'invoices.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'returns.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'credit_notes.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'procurement_finance.update_budget': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'evaluations.set_weights': { paramsTuple?: []; params?: {} }
    'invoices.set_tolerances': { paramsTuple?: []; params?: {} }
    'pricing.set_limit': { paramsTuple?: []; params?: {} }
    'fiscal.set_rounding': { paramsTuple: [ParamValue]; params: {'legalEntityId': ParamValue} }
    'fiscal_integration.update_settings': { paramsTuple: [ParamValue]; params: {'legalEntityId': ParamValue} }
    'finance_forecast.update_settings': { paramsTuple?: []; params?: {} }
    'finance_forecast.update_minimum': { paramsTuple?: []; params?: {} }
    'finance_forecast_scenarios.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'finance_budgets.update_settings': { paramsTuple?: []; params?: {} }
    'finance_budgets.save_lines': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reconciliation.rules': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payments.update_settings': { paramsTuple: [ParamValue]; params: {'legalEntityId': ParamValue} }
    'platform.set_override': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'feature': ParamValue} }
  }
}
declare module '@adonisjs/core/types/http' {
  export interface RoutesList extends ScannedRoutes {}
}