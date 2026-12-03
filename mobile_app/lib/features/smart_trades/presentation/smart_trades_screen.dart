import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/api/api_client.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/providers/api_providers.dart';

final _smartTradesDataProvider = FutureProvider<Map<String, dynamic>>((ref) async {
  final api = ref.read(apiClientProvider);
  // Fetch active orders, DCA plans, and rules via chat commands
  final results = await Future.wait([
    api.post('/api/v1/chat', body: {'message': 'show my orders', 'conversationId': '_smart_trades_orders'}),
    api.post('/api/v1/chat', body: {'message': 'show my DCA plans', 'conversationId': '_smart_trades_dca'}),
    api.post('/api/v1/chat', body: {'message': 'show my rules', 'conversationId': '_smart_trades_rules'}),
  ]);
  return {
    'orders': results[0],
    'dca': results[1],
    'rules': results[2],
  };
});

class SmartTradesScreen extends ConsumerWidget {
  const SmartTradesScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final colors = CoinDCXTheme.of(context);
    final dataAsync = ref.watch(_smartTradesDataProvider);

    return Scaffold(
      appBar: AppBar(
        title: const Text('Smart Trades'),
        actions: [
          IconButton(
            icon: const Icon(Icons.refresh_rounded),
            onPressed: () => ref.invalidate(_smartTradesDataProvider),
          ),
        ],
      ),
      body: dataAsync.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (err, _) => Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.error_outline, size: 48, color: colors.generalForegroundTertiary),
              const SizedBox(height: CoinDCXSpacing.md),
              Text('Could not load smart trades', style: CoinDCXTypography.bodyLarge.copyWith(color: colors.generalForegroundSecondary)),
              TextButton(onPressed: () => ref.invalidate(_smartTradesDataProvider), child: const Text('Retry')),
            ],
          ),
        ),
        data: (data) => _buildContent(context, ref, data, colors),
      ),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: () => _showCreateSheet(context, ref),
        icon: const Icon(Icons.add_rounded),
        label: const Text('New'),
        backgroundColor: colors.actionBackgroundPrimary,
      ),
    );
  }

  Widget _buildContent(BuildContext context, WidgetRef ref, Map<String, dynamic> data, CoinDCXColorScheme colors) {
    final orderCards = _extractCards(data['orders'], 'limit_orders');
    final dcaCards = _extractCards(data['dca'], 'dca_plan');
    final ruleCards = _extractCards(data['rules'], 'conditional_rule');

    final hasAny = orderCards.isNotEmpty || dcaCards.isNotEmpty || ruleCards.isNotEmpty;

    if (!hasAny) {
      return _buildEmptyState(context, colors);
    }

    return ListView(
      padding: const EdgeInsets.all(CoinDCXSpacing.md),
      children: [
        // Quick action chips
        SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          child: Row(
            children: [
              _quickChip('Stop Loss', Icons.shield_outlined, colors, () => _sendCommand(context, ref, 'set stop loss SOL at 10%')),
              _quickChip('Take Profit', Icons.trending_up_rounded, colors, () => _sendCommand(context, ref, 'set take profit SOL at 20%')),
              _quickChip('DCA', Icons.repeat_rounded, colors, () => _sendCommand(context, ref, 'DCA into SOL \$50 daily')),
              _quickChip('Price Alert', Icons.notifications_active_outlined, colors, () => _sendCommand(context, ref, 'alert me when SOL hits \$200')),
            ],
          ),
        ),
        const SizedBox(height: CoinDCXSpacing.lg),

        // Limit Orders
        if (orderCards.isNotEmpty) ...[
          _sectionHeader('Limit Orders', Icons.gavel_rounded, orderCards.length, colors),
          const SizedBox(height: CoinDCXSpacing.sm),
          ...orderCards.map((card) => _buildOrderCard(card, colors)),
          const SizedBox(height: CoinDCXSpacing.lg),
        ],

        // DCA Plans
        if (dcaCards.isNotEmpty) ...[
          _sectionHeader('DCA Plans', Icons.repeat_rounded, dcaCards.length, colors),
          const SizedBox(height: CoinDCXSpacing.sm),
          ...dcaCards.map((card) => _buildDCACard(card, colors)),
          const SizedBox(height: CoinDCXSpacing.lg),
        ],

        // Conditional Rules
        if (ruleCards.isNotEmpty) ...[
          _sectionHeader('Conditional Rules', Icons.rule_rounded, ruleCards.length, colors),
          const SizedBox(height: CoinDCXSpacing.sm),
          ...ruleCards.map((card) => _buildRuleCard(card, colors)),
        ],
      ],
    );
  }

  Widget _buildEmptyState(BuildContext context, CoinDCXColorScheme colors) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(CoinDCXSpacing.xxl),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.auto_awesome_outlined, size: 64, color: colors.generalForegroundTertiary),
            const SizedBox(height: CoinDCXSpacing.lg),
            Text('No Smart Trades Active', style: CoinDCXTypography.heading3.copyWith(color: colors.generalForegroundPrimary)),
            const SizedBox(height: CoinDCXSpacing.xs),
            Text(
              'Set up stop-losses, take-profits, DCA plans, price alerts, and conditional rules to automate your trading.',
              style: CoinDCXTypography.bodyMedium.copyWith(color: colors.generalForegroundSecondary),
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: CoinDCXSpacing.xl),
            Wrap(
              spacing: CoinDCXSpacing.sm,
              runSpacing: CoinDCXSpacing.sm,
              alignment: WrapAlignment.center,
              children: [
                _exampleChip('Stop loss SOL -10%', colors),
                _exampleChip('Take profit ETH +20%', colors),
                _exampleChip('DCA into SOL \$50/day', colors),
                _exampleChip('Alert SOL > \$200', colors),
                _exampleChip('Buy when RSI < 30', colors),
                _exampleChip('Buy dip 40%', colors),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Widget _exampleChip(String label, CoinDCXColorScheme colors) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(
        color: colors.generalBackgroundBgL2,
        borderRadius: BorderRadius.circular(CoinDCXSpacing.radiusFull),
        border: Border.all(color: colors.generalStrokeL1),
      ),
      child: Text(label, style: CoinDCXTypography.caption.copyWith(color: colors.generalForegroundSecondary, fontSize: 11)),
    );
  }

  Widget _quickChip(String label, IconData icon, CoinDCXColorScheme colors, VoidCallback onTap) {
    return Padding(
      padding: const EdgeInsets.only(right: CoinDCXSpacing.sm),
      child: GestureDetector(
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          decoration: BoxDecoration(
            color: colors.actionBackgroundPrimary.withValues(alpha: 0.1),
            borderRadius: BorderRadius.circular(CoinDCXSpacing.radiusFull),
            border: Border.all(color: colors.actionBackgroundPrimary.withValues(alpha: 0.3)),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(icon, size: 14, color: colors.actionBackgroundPrimary),
              const SizedBox(width: 6),
              Text(label, style: CoinDCXTypography.buttonSm.copyWith(color: colors.actionBackgroundPrimary, fontSize: 12)),
            ],
          ),
        ),
      ),
    );
  }

  Widget _sectionHeader(String title, IconData icon, int count, CoinDCXColorScheme colors) {
    return Row(
      children: [
        Icon(icon, size: 18, color: colors.generalForegroundPrimary),
        const SizedBox(width: 6),
        Text(title, style: CoinDCXTypography.heading3.copyWith(color: colors.generalForegroundPrimary)),
        const SizedBox(width: CoinDCXSpacing.xs),
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
          decoration: BoxDecoration(
            color: colors.actionBackgroundPrimary.withValues(alpha: 0.2),
            borderRadius: BorderRadius.circular(CoinDCXSpacing.radiusFull),
          ),
          child: Text('$count', style: CoinDCXTypography.caption.copyWith(color: colors.actionBackgroundPrimary, fontWeight: FontWeight.w600)),
        ),
      ],
    );
  }

  Widget _buildOrderCard(Map<String, dynamic> order, CoinDCXColorScheme colors) {
    final token = order['token'] as String? ?? '';
    final type = order['orderType'] as String? ?? '';
    final trigger = (order['triggerPrice'] as num?)?.toDouble() ?? 0;
    final amount = (order['amountUsd'] as num?)?.toDouble() ?? 0;
    final status = order['status'] as String? ?? 'active';

    final isStopLoss = type == 'stop_loss';
    final typeColor = isStopLoss ? colors.negativeBackgroundPrimary : colors.positiveBackgroundPrimary;
    final typeLabel = type.replaceAll('_', ' ').toUpperCase();

    return Container(
      margin: const EdgeInsets.only(bottom: CoinDCXSpacing.xs),
      padding: const EdgeInsets.all(CoinDCXSpacing.md),
      decoration: BoxDecoration(
        color: colors.generalBackgroundBgL2,
        borderRadius: BorderRadius.circular(CoinDCXSpacing.radiusMd),
        border: Border.all(color: typeColor.withValues(alpha: 0.2)),
      ),
      child: Row(
        children: [
          Container(
            width: 36, height: 36,
            decoration: BoxDecoration(
              color: typeColor.withValues(alpha: 0.15),
              borderRadius: BorderRadius.circular(CoinDCXSpacing.radiusFull),
            ),
            child: Icon(
              isStopLoss ? Icons.shield_rounded : Icons.trending_up_rounded,
              size: 18, color: typeColor,
            ),
          ),
          const SizedBox(width: CoinDCXSpacing.sm),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Text(token, style: CoinDCXTypography.bodyLarge.copyWith(color: colors.generalForegroundPrimary, fontWeight: FontWeight.w600)),
                    const SizedBox(width: 6),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                      decoration: BoxDecoration(
                        color: typeColor.withValues(alpha: 0.15),
                        borderRadius: BorderRadius.circular(CoinDCXSpacing.radiusFull),
                      ),
                      child: Text(typeLabel, style: CoinDCXTypography.caption.copyWith(color: typeColor, fontSize: 8, fontWeight: FontWeight.w700)),
                    ),
                  ],
                ),
                Text('Trigger: \$${trigger.toStringAsFixed(trigger < 1 ? 8 : 2)} · \$${amount.toStringAsFixed(0)}',
                  style: CoinDCXTypography.caption.copyWith(color: colors.generalForegroundTertiary)),
              ],
            ),
          ),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
            decoration: BoxDecoration(
              color: status == 'active' ? colors.positiveBackgroundPrimary.withValues(alpha: 0.15) : colors.generalForegroundTertiary.withValues(alpha: 0.15),
              borderRadius: BorderRadius.circular(CoinDCXSpacing.radiusFull),
            ),
            child: Text(status.toUpperCase(), style: CoinDCXTypography.caption.copyWith(
              color: status == 'active' ? colors.positiveBackgroundPrimary : colors.generalForegroundTertiary,
              fontSize: 9, fontWeight: FontWeight.w600)),
          ),
        ],
      ),
    );
  }

  Widget _buildDCACard(Map<String, dynamic> plan, CoinDCXColorScheme colors) {
    final token = plan['token'] as String? ?? '';
    final amountPerBuy = (plan['amountPerBuy'] as num?)?.toDouble() ?? 0;
    final completedBuys = (plan['completedBuys'] as num?)?.toInt() ?? 0;
    final totalBuys = (plan['totalBuys'] as num?)?.toInt() ?? 0;
    final totalSpent = (plan['totalSpent'] as num?)?.toDouble() ?? 0;
    final status = plan['status'] as String? ?? 'active';
    final progress = totalBuys > 0 ? completedBuys / totalBuys : 0.0;

    return Container(
      margin: const EdgeInsets.only(bottom: CoinDCXSpacing.xs),
      padding: const EdgeInsets.all(CoinDCXSpacing.md),
      decoration: BoxDecoration(
        color: colors.generalBackgroundBgL2,
        borderRadius: BorderRadius.circular(CoinDCXSpacing.radiusMd),
        border: Border.all(color: colors.actionBackgroundPrimary.withValues(alpha: 0.2)),
      ),
      child: Column(
        children: [
          Row(
            children: [
              Container(
                width: 36, height: 36,
                decoration: BoxDecoration(
                  color: colors.actionBackgroundPrimary.withValues(alpha: 0.15),
                  borderRadius: BorderRadius.circular(CoinDCXSpacing.radiusFull),
                ),
                child: Icon(Icons.repeat_rounded, size: 18, color: colors.actionBackgroundPrimary),
              ),
              const SizedBox(width: CoinDCXSpacing.sm),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('DCA $token', style: CoinDCXTypography.bodyLarge.copyWith(color: colors.generalForegroundPrimary, fontWeight: FontWeight.w600)),
                    Text('\$${amountPerBuy.toStringAsFixed(0)}/buy · $completedBuys/$totalBuys buys · \$${totalSpent.toStringAsFixed(0)} spent',
                      style: CoinDCXTypography.caption.copyWith(color: colors.generalForegroundTertiary)),
                  ],
                ),
              ),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                decoration: BoxDecoration(
                  color: (status == 'active' ? colors.positiveBackgroundPrimary : colors.generalForegroundTertiary).withValues(alpha: 0.15),
                  borderRadius: BorderRadius.circular(CoinDCXSpacing.radiusFull),
                ),
                child: Text(status.toUpperCase(), style: CoinDCXTypography.caption.copyWith(
                  color: status == 'active' ? colors.positiveBackgroundPrimary : colors.generalForegroundTertiary,
                  fontSize: 9, fontWeight: FontWeight.w600)),
              ),
            ],
          ),
          const SizedBox(height: CoinDCXSpacing.sm),
          ClipRRect(
            borderRadius: BorderRadius.circular(2),
            child: LinearProgressIndicator(
              value: progress,
              backgroundColor: colors.generalStrokeL1,
              valueColor: AlwaysStoppedAnimation(colors.actionBackgroundPrimary),
              minHeight: 4,
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildRuleCard(Map<String, dynamic> rule, CoinDCXColorScheme colors) {
    final token = rule['token'] as String? ?? '';
    final conditionType = rule['conditionType'] as String? ?? '';
    final action = rule['action'] as String? ?? 'buy';
    final status = rule['status'] as String? ?? 'active';

    return Container(
      margin: const EdgeInsets.only(bottom: CoinDCXSpacing.xs),
      padding: const EdgeInsets.all(CoinDCXSpacing.md),
      decoration: BoxDecoration(
        color: colors.generalBackgroundBgL2,
        borderRadius: BorderRadius.circular(CoinDCXSpacing.radiusMd),
        border: Border.all(color: const Color(0xFFFFAA00).withValues(alpha: 0.2)),
      ),
      child: Row(
        children: [
          Container(
            width: 36, height: 36,
            decoration: BoxDecoration(
              color: const Color(0xFFFFAA00).withValues(alpha: 0.15),
              borderRadius: BorderRadius.circular(CoinDCXSpacing.radiusFull),
            ),
            child: const Icon(Icons.rule_rounded, size: 18, color: Color(0xFFFFAA00)),
          ),
          const SizedBox(width: CoinDCXSpacing.sm),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('${action.toUpperCase()} $token', style: CoinDCXTypography.bodyLarge.copyWith(color: colors.generalForegroundPrimary, fontWeight: FontWeight.w600)),
                Text('When: ${conditionType.replaceAll('_', ' ')}',
                  style: CoinDCXTypography.caption.copyWith(color: colors.generalForegroundTertiary)),
              ],
            ),
          ),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
            decoration: BoxDecoration(
              color: (status == 'active' ? colors.positiveBackgroundPrimary : colors.generalForegroundTertiary).withValues(alpha: 0.15),
              borderRadius: BorderRadius.circular(CoinDCXSpacing.radiusFull),
            ),
            child: Text(status.toUpperCase(), style: CoinDCXTypography.caption.copyWith(
              color: status == 'active' ? colors.positiveBackgroundPrimary : colors.generalForegroundTertiary,
              fontSize: 9, fontWeight: FontWeight.w600)),
          ),
        ],
      ),
    );
  }

  List<Map<String, dynamic>> _extractCards(Map<String, dynamic>? response, String cardType) {
    if (response == null) return [];
    final cards = response['cards'] as List<dynamic>?;
    if (cards == null) return [];
    final items = <Map<String, dynamic>>[];
    for (final card in cards) {
      final c = card as Map<String, dynamic>;
      if (c['type'] != cardType) continue;
      final data = c['data'];
      if (data is Map<String, dynamic>) {
        // limit_orders card has { orders: [...] }
        final ordersList = data['orders'] as List<dynamic>?;
        if (ordersList != null) {
          items.addAll(ordersList.cast<Map<String, dynamic>>());
        } else {
          items.add(data);
        }
      }
    }
    return items;
  }

  void _sendCommand(BuildContext context, WidgetRef ref, String command) {
    // Navigate to chat with pre-filled command
    Navigator.pushNamed(context, '/chat');
  }

  void _showCreateSheet(BuildContext context, WidgetRef ref) {
    final colors = CoinDCXTheme.of(context);
    showModalBottomSheet(
      context: context,
      backgroundColor: colors.generalBackgroundBgL1,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(16)),
      ),
      isScrollControlled: true,
      builder: (ctx) => DraggableScrollableSheet(
        initialChildSize: 0.55,
        minChildSize: 0.3,
        maxChildSize: 0.7,
        expand: false,
        builder: (_, scrollController) => SingleChildScrollView(
          controller: scrollController,
          padding: const EdgeInsets.all(CoinDCXSpacing.lg),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Center(
                child: Container(
                  width: 40, height: 4,
                  margin: const EdgeInsets.only(bottom: CoinDCXSpacing.md),
                  decoration: BoxDecoration(
                    color: colors.generalForegroundTertiary.withValues(alpha: 0.3),
                    borderRadius: BorderRadius.circular(2),
                  ),
                ),
              ),
              Text('Create Smart Trade', style: CoinDCXTypography.heading3.copyWith(color: colors.generalForegroundPrimary)),
              const SizedBox(height: CoinDCXSpacing.sm),
              Text('Use the AI chat to set up smart trades:', style: CoinDCXTypography.bodyMedium.copyWith(color: colors.generalForegroundSecondary)),
              const SizedBox(height: CoinDCXSpacing.md),
              _createOption(ctx, Icons.shield_outlined, 'Stop Loss', '"set stop loss SOL at 10% below"', colors),
              _createOption(ctx, Icons.trending_up_rounded, 'Take Profit', '"take profit ETH at \$4000"', colors),
              _createOption(ctx, Icons.repeat_rounded, 'DCA Plan', '"DCA into SOL \$50 daily for 10 days"', colors),
              _createOption(ctx, Icons.notifications_active_outlined, 'Price Alert', '"alert me when BTC hits \$100K"', colors),
              _createOption(ctx, Icons.rule_rounded, 'Conditional Rule', '"buy SOL when RSI below 30"', colors),
              const SizedBox(height: CoinDCXSpacing.lg),
            ],
          ),
        ),
      ),
    );
  }

  Widget _createOption(BuildContext context, IconData icon, String title, String example, CoinDCXColorScheme colors) {
    return GestureDetector(
      onTap: () {
        Navigator.pop(context);
        Navigator.pushNamed(context, '/chat');
      },
      child: Container(
        margin: const EdgeInsets.only(bottom: CoinDCXSpacing.xs),
        padding: const EdgeInsets.all(CoinDCXSpacing.sm),
        decoration: BoxDecoration(
          color: colors.generalBackgroundBgL2,
          borderRadius: BorderRadius.circular(CoinDCXSpacing.radiusMd),
        ),
        child: Row(
          children: [
            Icon(icon, size: 20, color: colors.actionBackgroundPrimary),
            const SizedBox(width: CoinDCXSpacing.sm),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(title, style: CoinDCXTypography.bodyLarge.copyWith(color: colors.generalForegroundPrimary, fontSize: 14)),
                  Text(example, style: CoinDCXTypography.caption.copyWith(color: colors.generalForegroundTertiary, fontSize: 11, fontStyle: FontStyle.italic)),
                ],
              ),
            ),
            Icon(Icons.chevron_right_rounded, size: 18, color: colors.generalForegroundTertiary),
          ],
        ),
      ),
    );
  }
}
