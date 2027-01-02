from datetime import date, timedelta
from django.contrib import messages
from django.contrib.auth import login
from django.contrib.auth.decorators import login_required
from django.core.paginator import Paginator
from django.db.models import Sum, Q
from django.shortcuts import get_object_or_404, redirect, render
from django.utils import timezone

from .decorators import role_required
from .forms import (
    MemberRegistrationForm,
    MemberForm,
    PaymentForm,
    WorkoutPlanForm,
    DietPlanForm,
    FitnessProgressForm,
)
from .models import (
    Member,
    Trainer,
    MembershipPlan,
    Payment,
    WorkoutPlan,
    DietPlan,
    Attendance,
    FitnessProgress,
    Notification,
)
from .currency import format_inr


def register_view(request):
    if request.method == 'POST':
        form = MemberRegistrationForm(request.POST)
        if form.is_valid():
            user = form.save(commit=False)
            user.role = 'member'
            user.save()
            Member.objects.create(
                user=user,
                member_code=f'MEM-{1000 + user.id}',
                age=form.cleaned_data['age'],
                gender=form.cleaned_data['gender'],
                address=form.cleaned_data.get('address', ''),
            )
            login(request, user)
            messages.success(request, 'Member account created successfully.')
            return redirect('dashboard')
    else:
        form = MemberRegistrationForm()
    return render(request, 'registration/register.html', {'form': form})


@login_required
def dashboard_view(request):
    today = date.today()
    if request.user.role == 'admin':
        total_revenue = Payment.objects.filter(status='Completed').aggregate(Sum('amount'))['amount__sum'] or 0
        context = {
            'total_members': Member.objects.count(),
            'active_members': Member.objects.filter(membership_status='Active').count(),
            'expired_members': Member.objects.filter(membership_status='Expired').count(),
            'total_trainers': Trainer.objects.count(),
            'today_attendance': Attendance.objects.filter(date=today).count(),
            'total_revenue': total_revenue,
            'total_revenue_inr': format_inr(total_revenue),
            'pending_payments': Payment.objects.filter(status='Pending').aggregate(Sum('amount'))['amount__sum'] or 0,
            'upcoming_expirations': Member.objects.filter(
                membership_status='Active',
                membership_end_date__range=[today, today + timedelta(days=14)],
            ),
            'recent_payments': Payment.objects.select_related('member__user').order_by('-id')[:6],
        }
        return render(request, 'dashboard.html', context)

    if request.user.role == 'trainer':
        trainer = get_object_or_404(Trainer, user=request.user)
        assigned = Member.objects.filter(trainer=trainer)
        context = {
            'trainer': trainer,
            'assigned_members': assigned,
            'today_attendance': Attendance.objects.filter(member__in=assigned, date=today),
            'workouts_count': WorkoutPlan.objects.filter(trainer=trainer).count(),
            'diets_count': DietPlan.objects.filter(trainer=trainer).count(),
        }
        return render(request, 'dashboard.html', context)

    member = get_object_or_404(Member, user=request.user)
    context = {
        'member': member,
        'payments': member.payments.all().order_by('-payment_date'),
        'workouts': member.workouts.all(),
        'diets': member.diets.all(),
        'attendance': member.attendance_logs.all().order_by('-date')[:30],
        'progress': member.progress_records.all().order_by('recorded_date'),
        'notifications': request.user.notifications.all().order_by('-created_at')[:20],
    }
    return render(request, 'dashboard.html', context)


@role_required('admin', 'trainer')
def member_list_view(request):
    qs = Member.objects.select_related('user', 'trainer__user', 'plan').all()
    if request.user.role == 'trainer':
        qs = qs.filter(trainer__user=request.user)
    q = request.GET.get('q', '').strip()
    status = request.GET.get('status', '').strip()
    if q:
        qs = qs.filter(Q(user__first_name__icontains=q) | Q(user__email__icontains=q) | Q(member_code__icontains=q))
    if status in ('Active', 'Expired', 'Pending'):
        qs = qs.filter(membership_status=status)
    paginator = Paginator(qs.order_by('-id'), 10)
    page_obj = paginator.get_page(request.GET.get('page'))
    return render(request, 'members/list.html', {'page_obj': page_obj, 'q': q, 'status': status})


@role_required('admin')
def confirm_payment_view(request, payment_id):
    payment = get_object_or_404(Payment, id=payment_id)
    if request.method == 'POST':
        payment.confirm(request.user)
        messages.success(request, f'Payment {payment.receipt_number} confirmed.')
    return redirect('payments_list')


@login_required
def mark_attendance_checkin(request):
    if request.method == 'POST':
        member = get_object_or_404(Member, user=request.user)
        today = date.today()
        if Attendance.objects.filter(member=member, date=today).exists():
            messages.error(request, 'Attendance already marked for today.')
        else:
            Attendance.objects.create(
                member=member,
                date=today,
                check_in_time=timezone.now().time(),
            )
            messages.success(request, 'Checked in successfully.')
    return redirect('dashboard')


@login_required
def log_progress_view(request):
    member = get_object_or_404(Member, user=request.user)
    if request.method == 'POST':
        form = FitnessProgressForm(request.POST)
        if form.is_valid():
            entry = form.save(commit=False)
            entry.member = member
            entry.save()
            messages.success(request, f'Progress logged. Calculated BMI: {entry.bmi}')
            return redirect('dashboard')
    else:
        form = FitnessProgressForm()
    return render(request, 'progress/form.html', {'form': form})
